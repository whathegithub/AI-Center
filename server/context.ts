import fs from 'node:fs';
import path from 'node:path';
import type {
  ConfigBoardPayload,
  EventDTO,
  NoteDTO,
  ProjectDTO,
} from './types.js';

export const CONTEXT_FILE_NAME = '.ai-context.md';
export const AGENTS_START_MARKER = '<!-- AI-CENTER:CONTEXT:START -->';
export const AGENTS_END_MARKER = '<!-- AI-CENTER:CONTEXT:END -->';
export const MCP_START_MARKER = '<!-- AI-CENTER:MCP:START -->';
export const MCP_END_MARKER = '<!-- AI-CENTER:MCP:END -->';

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
];

export function containsLikelySecret(text: string | null | undefined): boolean {
  if (!text) return false;
  return SECRET_PATTERNS.some((re) => re.test(text));
}

export function buildMcpProtocolSnippet(): string {
  return [
    '## AI-Center 协作约定',
    '- 开始任务前，若 `ai-center` MCP 可用，先调用 `get_project_context(projectPath)` 了解当前进展、告警与坑点。',
    '- 完成关键步骤或结束会话前，调用 `report_progress` 更新「做到哪了 & 下次从哪继续」。',
    '- 踩到重要坑、做出架构决策或新增前置依赖时，调用 `report_note` 或 `report_checklist_item` 记录。',
    '- 严禁通过 MCP 上报任何密钥、Token 或 `.env` 明文值。',
  ].join('\n');
}

export function buildMcpConfigJson(mcpEntryPath: string, serverUrl: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'ai-center': {
          command: 'node',
          args: [mcpEntryPath],
          env: {
            AI_CENTER_URL: serverUrl,
          },
        },
      },
    },
    null,
    2,
  );
}

export function buildGlobalRuleSnippet(): string {
  return [
    '若 `ai-center` MCP 可用且当前项目已在 AI-Center 收录（未收录则忽略）：',
    '- 开工前调用 `get_project_context(projectPath)` 读取当前进展、告警与坑点。',
    '- 完成关键步骤或结束任务前调用 `report_progress` 记录进展与下一步。',
    '- 发现重要坑点、决策或前置依赖时调用 `report_note` / `report_checklist_item`。',
    '- 严禁上报任何密钥、Token 或 `.env` 明文值。',
  ].join('\n');
}

const NOTE_KIND_LABEL: Record<NoteDTO['kind'], string> = {
  progress: '进展',
  decision: '决策 / 坑点',
  milestone: '里程碑',
  abandon: '搁置原因',
};

export interface BuildProjectContextInput {
  project: ProjectDTO;
  pinnedProgress: NoteDTO | null;
  notes: NoteDTO[];
  recentEvents: EventDTO[];
  board: ConfigBoardPayload;
}

export function buildProjectContextMarkdown(input: BuildProjectContextInput): string {
  const { project, pinnedProgress, notes, recentEvents, board } = input;
  const lines: string[] = [];

  lines.push(`# ${project.name} · 项目上下文`);
  lines.push('');
  lines.push(`- **路径**：\`${project.path}\``);
  if (project.stack.length > 0) {
    lines.push(`- **技术栈**：${project.stack.join(' / ')}`);
  }
  const stageLabels: Record<ProjectDTO['stage'], string> = {
    ready: '拿来即用',
    wip: '进行中',
    experiment: '实验中',
    shelved: '已搁置',
  };
  lines.push(`- **状态**：${stageLabels[project.stage] ?? project.stage}${project.stalled ? '（长期停滞）' : ''}`);
  if (project.currentBranch) {
    const dirty = project.dirtyCount > 0 ? ` · ${project.dirtyCount} 个未提交改动` : '';
    lines.push(`- **分支**：\`${project.currentBranch}\`${dirty}`);
  }
  if (project.repoUrl) lines.push(`- **仓库**：${project.repoUrl}`);
  if (project.deployUrl) lines.push(`- **线上地址**：${project.deployUrl}`);

  const summary = project.aiProfile?.purpose || project.summary || project.aiProfile?.summary;
  if (summary) {
    lines.push('');
    lines.push('## 项目定位');
    lines.push(summary);
  }

  if (pinnedProgress) {
    lines.push('');
    lines.push('## 当前进展（置顶）');
    lines.push(pinnedProgress.content.trim());
  }

  // Alerts only (todo / warn / missing path / degraded watcher)
  const alertItems: string[] = [];
  if (project.pathState === 'missing') {
    alertItems.push(`- **[路径失效]** 原目录 \`${project.path}\` 不存在或已移动`);
  }
  if (project.degradedWatcher) {
    alertItems.push('- **[监听降级]** 文件数过多，已降级为定时巡检');
  }
  for (const section of board.sections) {
    for (const item of section.items) {
      if (item.tone === 'todo' || item.tone === 'warn') {
        const tag = item.tone === 'warn' ? '提醒' : '待办';
        const val = item.value ? `：\`${item.value}\`` : '';
        const detail = item.detail ? `（${item.detail}）` : '';
        alertItems.push(`- **[${tag} · ${section.title}]** ${item.label}${val}${detail}`);
      }
    }
  }
  if (alertItems.length > 0) {
    lines.push('');
    lines.push('## 当前告警与待办项');
    lines.push(...alertItems.slice(0, 15));
  }

  // Runbook
  const runCmd = project.runCommand || project.detectedRunCommand || project.aiProfile?.runCommand;
  const prerequisites = project.aiProfile?.prerequisites ?? [];
  const quickCommands =
    project.aiProfile?.quickCommands && project.aiProfile.quickCommands.length > 0
      ? project.aiProfile.quickCommands
      : project.commands;
  const gotchas = project.aiProfile?.gotchas ?? [];
  const nextSteps = project.aiProfile?.nextSteps ?? [];

  if (runCmd || prerequisites.length > 0 || quickCommands.length > 0 || gotchas.length > 0 || nextSteps.length > 0) {
    lines.push('');
    lines.push('## 30 秒 Runbook');
    if (runCmd) {
      lines.push(`- **推荐启动命令**：\`${runCmd}\``);
    }
    if (prerequisites.length > 0) {
      lines.push('- **运行前置准备**：');
      for (const p of prerequisites) lines.push(`  - ${p}`);
    }
    if (quickCommands.length > 0) {
      lines.push('- **常用命令**：');
      for (const c of quickCommands.slice(0, 8)) {
        lines.push(`  - ${c.label}：\`${c.command}\``);
      }
    }
    if (gotchas.length > 0) {
      lines.push('- **坑点与注意事项**：');
      for (const g of gotchas) lines.push(`  - ${g}`);
    }
    if (nextSteps.length > 0) {
      lines.push('- **建议下一步**：');
      for (const s of nextSteps) lines.push(`  - ${s}`);
    }
  }

  // Manual checklist & memo (unified with notes)
  const pendingManual = board.manual.items.filter((i) => !i.done);
  const doneManual = board.manual.items.filter((i) => i.done);
  if (pendingManual.length > 0 || doneManual.length > 0) {
    lines.push('');
    lines.push('## 前置检查清单');
    for (const item of pendingManual) {
      const val = item.value ? ` — \`${item.value}\`` : '';
      const note = item.note ? `（${item.note}）` : '';
      lines.push(`- [ ] ${item.label}${val}${note}`);
    }
    for (const item of doneManual.slice(0, 10)) {
      const val = item.value ? ` — \`${item.value}\`` : '';
      lines.push(`- [x] ${item.label}${val}`);
    }
  }

  if (board.manual.note.trim()) {
    lines.push('');
    lines.push('## 配置备忘录');
    lines.push(board.manual.note.trim());
  }

  const otherNotes = notes.filter((n) => !pinnedProgress || n.id !== pinnedProgress.id).slice(0, 8);
  if (otherNotes.length > 0) {
    lines.push('');
    lines.push('## 最近手记');
    for (const n of otherNotes) {
      const d = new Date(n.createdAt).toLocaleDateString('zh-CN');
      lines.push(`- **[${NOTE_KIND_LABEL[n.kind]} · ${d}]** ${n.content.replace(/\s+/g, ' ').trim()}`);
    }
  }

  if (recentEvents.length > 0) {
    lines.push('');
    lines.push('## 最近代码动态');
    for (const ev of recentEvents.slice(0, 8)) {
      const d = new Date(ev.occurredAt).toLocaleDateString('zh-CN');
      lines.push(`- ${d} · \`${ev.type}\` · ${ev.title}`);
    }
  }

  lines.push('');
  lines.push('> 以上上下文由本地 AI-Center 生成。如需继续开发，请先阅读当前进展、告警项与坑点，再开始修改。');
  lines.push('');
  return lines.join('\n');
}

function upsertMarkedSection(
  targetPath: string,
  startMarker: string,
  endMarker: string,
  body: string,
): void {
  const wrapped = `${startMarker}\n${body.trim()}\n${endMarker}`;
  if (fs.existsSync(targetPath)) {
    const existing = fs.readFileSync(targetPath, 'utf8');
    const startIdx = existing.indexOf(startMarker);
    const endIdx = existing.indexOf(endMarker);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const before = existing.slice(0, startIdx).trimEnd();
      const after = existing.slice(endIdx + endMarker.length).trimStart();
      const next = [before, wrapped, after].filter(Boolean).join('\n\n') + '\n';
      fs.writeFileSync(targetPath, next, 'utf8');
    } else {
      const next = `${existing.trimEnd()}\n\n${wrapped}\n`;
      fs.writeFileSync(targetPath, next, 'utf8');
    }
  } else {
    fs.writeFileSync(targetPath, `${wrapped}\n`, 'utf8');
  }
}

export function syncContextToProject(
  projectPath: string,
  markdown: string,
  mode: 'file' | 'agents_section',
): { targetPath: string; fileName: string } {
  if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
    throw new Error('项目目录不存在，无法写入上下文文件');
  }

  if (mode === 'file') {
    const targetPath = path.join(projectPath, CONTEXT_FILE_NAME);
    fs.writeFileSync(targetPath, markdown, 'utf8');
    return { targetPath, fileName: CONTEXT_FILE_NAME };
  }

  const targetPath = path.join(projectPath, 'AGENTS.md');
  upsertMarkedSection(targetPath, AGENTS_START_MARKER, AGENTS_END_MARKER, markdown);
  return { targetPath, fileName: 'AGENTS.md' };
}

export function syncMcpProtocolToProject(
  projectPath: string,
): { targetPath: string; fileName: string } {
  if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
    throw new Error('项目目录不存在，无法写入 MCP 协议');
  }
  const targetPath = path.join(projectPath, 'AGENTS.md');
  upsertMarkedSection(targetPath, MCP_START_MARKER, MCP_END_MARKER, buildMcpProtocolSnippet());
  return { targetPath, fileName: 'AGENTS.md' };
}

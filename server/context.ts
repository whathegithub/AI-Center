import fs from 'node:fs';
import path from 'node:path';
import { renderProjectMapMarkdown } from './collectors/projectMap.js';
import type {
  ConfigBoardPayload,
  EventDTO,
  NoteDTO,
  ProjectDTO,
  ProjectMapModule,
} from './types.js';

export const CONTEXT_FILE_NAME = '.ai-context.md';
export const PROJECT_MAP_FILE_NAME = 'PROJECT_MAP.md';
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

export function buildProjectMapRuleSnippet(): string {
  return [
    '## 项目地图（PROJECT_MAP.md）协作规则',
    '- 开始任务前：若当前项目根目录存在 `PROJECT_MAP.md`（或 `.ai/PROJECT_MAP.md`），先快速阅读一遍了解整体进度、当前焦点与卡点。',
    '- 结束对话前：仅当本次对话产生了实质代码改动、模块状态变化、新卡点或关键决策时，顺手更新当前项目的 `PROJECT_MAP.md`（纯问答/闲聊不要改）。',
    '- 写法要求：保持“覆盖式全景状态”（控制在 100 行以内），不要写成越来越长的流水账；历史演变由 AI-Center 自动对比快照记录。',
    '- 标准格式：YAML frontmatter（`stage`、`progress`、`focus`、`updated_at`）+ `## 一句话状态` + `## 模块进展`（用 `[x]` 完成、`[-]` 进行中、`[!]` 阻塞、`[ ]` 待做）+ `## 下一步` + `## 关键决策 / 避坑`。',
    '- 安全红线：严禁在 `PROJECT_MAP.md` 中写入任何密钥、Token 或 `.env` 明文值。',
  ].join('\n');
}

export function buildMcpProtocolSnippet(): string {
  return [
    '## AI-Center 协作约定',
    '- 开始任务前：若项目内存在 `PROJECT_MAP.md` 先阅读了解全局进展；若 `ai-center` MCP 可用，也可调用 `get_project_context(projectPath)` 了解告警与 Runbook。',
    '- 完成实质改动或结束会话前：更新当前项目的 `PROJECT_MAP.md`（或调用 `update_project_map`），保持覆盖式全景状态（`[x]`/`[-]`/`[!]`/`[ ]`），必要时调用 `report_progress` 补充交接断点。',
    '- 踩到重要坑、做出架构决策或新增前置依赖时，同步记入 `PROJECT_MAP.md` 或调用 `report_note` / `report_checklist_item`。',
    '- 严禁写入或上报任何密钥、Token 或 `.env` 明文值。',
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
    '【Project Map】若当前项目存在 `PROJECT_MAP.md`（或 `.ai/PROJECT_MAP.md`）：',
    '- 开工前先读一遍了解全局进度、当前焦点与卡点；',
    '- 本次对话有实质改动、模块状态变化、新卡点或决策时，收尾前覆盖式更新它（<=100 行，用 `[x]`/`[-]`/`[!]`/`[ ]` 标模块状态，不写流水账）。',
    '【AI-Center MCP】若 `ai-center` MCP 可用且项目已收录（未收录则忽略）：',
    '- 可调用 `get_project_context` 拉取上下文，`update_project_map` 更新项目地图，`report_progress` / `report_note` / `report_checklist_item` 补充记录。',
    '- 严禁写入或上报任何密钥、Token 或 `.env` 明文值。',
  ].join('\n');
}

export function buildProjectMapStarter(project: ProjectDTO): string {
  const modules: ProjectMapModule[] = [];
  if (project.aiProfile?.features?.length) {
    for (const feat of project.aiProfile.features.slice(0, 6)) {
      modules.push({
        name: feat.slice(0, 40),
        status: project.stage === 'ready' ? 'done' : 'in_progress',
        detail: null,
      });
    }
  }
  const overview =
    project.aiProfile?.purpose ||
    project.summary ||
    project.aiProfile?.summary ||
    null;

  return renderProjectMapMarkdown({
    projectName: project.name,
    stage: project.stage,
    focus: project.pinnedProgress?.slice(0, 80) ?? null,
    overview,
    modules,
    nextSteps: project.aiProfile?.nextSteps ?? [],
    decisions: project.aiProfile?.gotchas ?? [],
  });
}

export function buildProjectMapInitPrompt(project: ProjectDTO): string {
  return [
    `请通读当前项目（${project.name}），在项目根目录创建（或更新）一份通俗易懂的 \`PROJECT_MAP.md\`，用于让开发者和 AI-Center 一眼看清项目整体进展。`,
    '',
    '请严格使用以下结构（总长度控制在 60-100 行，覆盖式写“当前现状”，不要写成流水账，严禁包含任何密钥或 Token 明文）：',
    '',
    '```markdown',
    '---',
    'stage: wip            # ready | wip | experiment | shelved',
    'progress: 40          # 0-100',
    'focus: 当前正在聚焦的核心事项（一句话）',
    `updated_at: ${new Date().toISOString().slice(0, 10)}`,
    '---',
    '',
    `# 项目地图 · ${project.name}`,
    '',
    '## 一句话状态',
    '用 1-2 句大白话说明这个项目解决什么问题、目前整体做到哪一步了。',
    '',
    '## 模块进展',
    '- [x] **已完成模块名** — 一句话人话说明现状',
    '- [-] **进行中模块名** — 做到哪了、还差什么',
    '- [!] **阻塞模块名** — 卡在什么问题上（没有可不写）',
    '- [ ] **待做模块名** — 后续计划',
    '',
    '## 下一步',
    '1. 接下来最优先做的第 1 件事',
    '2. 第 2 件事',
    '',
    '## 关键决策 / 避坑',
    '- 记录 2-5 条最重要的架构选择或踩坑提醒',
    '```',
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

  if (project.projectMap?.exists) {
    const pm = project.projectMap;
    lines.push('');
    lines.push(`## 项目地图（${pm.file ?? PROJECT_MAP_FILE_NAME}）`);
    if (pm.focus) lines.push(`- **当前焦点**：${pm.focus}`);
    if (pm.progress !== null) {
      const countsHint =
        pm.counts.total > 0
          ? `（完成 ${pm.counts.done}/${pm.counts.total}${pm.counts.blocked > 0 ? ` · 阻塞 ${pm.counts.blocked}` : ''}）`
          : '';
      lines.push(`- **整体进度**：${pm.progress}%${countsHint}`);
    }
    if (pm.overview) lines.push(`- **一句话状态**：${pm.overview}`);
    if (pm.modules.length > 0) {
      lines.push('- **模块进展**：');
      const boxMap = { done: '[x]', in_progress: '[-]', blocked: '[!]', todo: '[ ]' } as const;
      for (const m of pm.modules.slice(0, 12)) {
        const detail = m.detail ? ` — ${m.detail}` : '';
        lines.push(`  - ${boxMap[m.status]} ${m.name}${detail}`);
      }
    }
    if (pm.nextSteps.length > 0) {
      lines.push('- **下一步**：');
      for (const step of pm.nextSteps.slice(0, 5)) {
        lines.push(`  - ${step}`);
      }
    }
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

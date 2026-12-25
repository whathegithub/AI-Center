import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ProjectMapModule,
  ProjectMapModuleStatus,
  ProjectMapSnapshot,
  ProjectStage,
} from '../types.js';

export const PROJECT_MAP_CANDIDATES = [
  'PROJECT_MAP.md',
  '.ai/PROJECT_MAP.md',
  '.ai/project-map.md',
  'project-map.md',
] as const;

const MAX_MAP_BYTES = 128 * 1024;

export interface RawProjectMapFile {
  file: string;
  fullPath: string;
  content: string;
  mtimeMs: number;
  hash: string;
}

export function findAndReadProjectMap(projectPath: string): RawProjectMapFile | null {
  for (const rel of PROJECT_MAP_CANDIDATES) {
    const fullPath = path.join(projectPath, ...rel.split('/'));
    try {
      if (!fs.existsSync(fullPath)) continue;
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size > MAX_MAP_BYTES) continue;
      const content = fs.readFileSync(fullPath, 'utf8');
      const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
      return {
        file: rel,
        fullPath,
        content,
        mtimeMs: Math.round(stat.mtimeMs),
        hash,
      };
    } catch {
      // ignore unreadable candidate
    }
  }
  return null;
}

function normalizeStage(raw: string | undefined): ProjectStage | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'ready' || v === 'done' || v === '已完成' || v === '拿来即用') return 'ready';
  if (v === 'wip' || v === 'active' || v === 'in_progress' || v === '进行中' || v === '开发中') return 'wip';
  if (v === 'experiment' || v === 'exp' || v === '实验中' || v === '实验') return 'experiment';
  if (v === 'shelved' || v === 'paused' || v === 'archived' || v === '已搁置' || v === '搁置') return 'shelved';
  return null;
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function stripInlineComment(raw: string): string {
  // Strip trailing unquoted YAML comments like `wip  # comment`
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function parseFrontmatter(content: string): {
  meta: Record<string, string>;
  body: string;
} {
  const normalized = content.replace(/^\uFEFF/, '');
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { meta: {}, body: normalized };
  }
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim().toLowerCase();
    const val = stripQuotes(stripInlineComment(trimmed.slice(sep + 1)));
    if (key && val) {
      meta[key] = val;
    }
  }
  return { meta, body: normalized.slice(match[0].length) };
}

type SectionKind = 'overview' | 'focus' | 'modules' | 'next' | 'blockers' | 'decisions' | 'other';

function classifyHeading(heading: string): SectionKind {
  const h = heading.trim().toLowerCase();
  if (/模块|进展|功能|里程碑|路线图|进度|module|progress|feature|milestone|roadmap/.test(h)) {
    return 'modules';
  }
  if (/下一步|接下来|待办|计划|next|todo|action/.test(h)) {
    return 'next';
  }
  if (/阻塞|卡点|风险|问题|blocker|blocked|risk/.test(h)) {
    return 'blockers';
  }
  if (/决策|避坑|踩坑|坑点|注意|约定|decision|gotcha|pitfall|caveat/.test(h)) {
    return 'decisions';
  }
  if (/焦点|聚焦|当前重点|focus/.test(h)) {
    return 'focus';
  }
  if (/一句话|当前状态|状态|概述|定位|简介|摘要|overview|status|summary|goal|目标/.test(h)) {
    return 'overview';
  }
  return 'other';
}

function cleanMarkdownText(raw: string): string {
  return raw
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitModuleNameAndDetail(text: string): { name: string; detail: string | null } {
  const trimmed = text.trim();
  // Match bold title followed by separator: **Title** — detail / **Title**: detail
  const boldMatch = trimmed.match(/^\*\*(.+?)\*\*\s*(?:[—–-]{1,2}|[:：])\s*(.+)$/);
  if (boldMatch) {
    return {
      name: cleanMarkdownText(boldMatch[1]),
      detail: cleanMarkdownText(boldMatch[2]) || null,
    };
  }
  const boldOnly = trimmed.match(/^\*\*(.+?)\*\*$/);
  if (boldOnly) {
    return { name: cleanMarkdownText(boldOnly[1]), detail: null };
  }

  // Try explicit separators
  const sepMatch = trimmed.match(/^(.+?)\s*(?:—|–|--|\s-\s|：|:\s)\s*(.+)$/);
  if (sepMatch) {
    const name = cleanMarkdownText(sepMatch[1]);
    const detail = cleanMarkdownText(sepMatch[2]);
    if (name) {
      return { name, detail: detail || null };
    }
  }
  return { name: cleanMarkdownText(trimmed), detail: null };
}

function parseModuleLine(rawLine: string): ProjectMapModule | null {
  const line = rawLine.trim();
  const bulletMatch = line.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
  if (!bulletMatch) return null;
  let rest = bulletMatch[1].trim();
  let status: ProjectMapModuleStatus | null = null;

  // 1. Checkbox marker: [x], [-], [~], [/], [!], [ ]
  const cbMatch = rest.match(/^\[([ xX\-~/!])\]\s*(.+)$/);
  if (cbMatch) {
    const mark = cbMatch[1];
    rest = cbMatch[2].trim();
    if (mark === 'x' || mark === 'X') status = 'done';
    else if (mark === '-' || mark === '~' || mark === '/') status = 'in_progress';
    else if (mark === '!') status = 'blocked';
    else status = 'todo';
  } else {
    // 2. Leading emoji marker
    if (/^(?:✅|✔|☑️)\s*/.test(rest)) {
      status = 'done';
      rest = rest.replace(/^(?:✅|✔|☑️)\s*/, '').trim();
    } else if (/^(?:🚧|🔄|⏳|🔨|🟡)\s*/.test(rest)) {
      status = 'in_progress';
      rest = rest.replace(/^(?:🚧|🔄|⏳|🔨|🟡)\s*/, '').trim();
    } else if (/^(?:⚠️?|🚫|❌|🔴)\s*/.test(rest)) {
      status = 'blocked';
      rest = rest.replace(/^(?:⚠️?|🚫|❌|🔴)\s*/, '').trim();
    } else if (/^(?:📋|⬜|◻️?|🗓️?)\s*/.test(rest)) {
      status = 'todo';
      rest = rest.replace(/^(?:📋|⬜|◻️?|🗓️?)\s*/, '').trim();
    }
  }

  if (!status || !rest) return null;
  const { name, detail } = splitModuleNameAndDetail(rest);
  if (!name) return null;
  return { name: name.slice(0, 120), status, detail: detail ? detail.slice(0, 300) : null };
}

function parseListItemText(rawLine: string): string | null {
  const line = rawLine.trim();
  const m = line.match(/^(?:[-*+]|\d+\.)\s+(?:\[[ xX\-~/!]\]\s*)?(.+)$/);
  if (!m) return null;
  const text = cleanMarkdownText(m[1]);
  return text ? text.slice(0, 300) : null;
}

export function parseProjectMapMarkdown(
  content: string,
  metaOverrides?: { file?: string | null; hash?: string | null; mtimeMs?: number | null },
): ProjectMapSnapshot {
  const { meta, body } = parseFrontmatter(content);

  const stage = normalizeStage(meta.stage ?? meta['阶段']);
  let explicitProgress: number | null = null;
  const rawProgress = meta.progress ?? meta['进度'];
  if (rawProgress) {
    const num = Number(rawProgress.replace(/%$/, '').trim());
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      explicitProgress = Math.round(num);
    }
  }
  let focus = meta.focus ?? meta.current_focus ?? meta['当前焦点'] ?? meta['当前聚焦'] ?? null;
  const updatedAtText = meta.updated_at ?? meta.updated ?? meta['更新时间'] ?? null;

  let currentSection: SectionKind = 'other';
  let inCodeFence = false;
  const overviewLines: string[] = [];
  const modules: ProjectMapModule[] = [];
  const fallbackModules: ProjectMapModule[] = [];
  const nextSteps: string[] = [];
  const blockers: string[] = [];
  const decisions: string[] = [];

  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const headingMatch = trimmed.match(/^#{2,3}\s+(.+)$/);
    if (headingMatch) {
      currentSection = classifyHeading(headingMatch[1]);
      continue;
    }
    if (/^#\s+/.test(trimmed) || !trimmed) {
      continue;
    }

    if (currentSection === 'modules') {
      const mod = parseModuleLine(trimmed);
      if (mod && modules.length < 40) {
        modules.push(mod);
      }
      continue;
    }

    if (currentSection === 'next') {
      const item = parseListItemText(trimmed);
      if (item && nextSteps.length < 8) {
        nextSteps.push(item);
      }
      continue;
    }

    if (currentSection === 'blockers') {
      const item = parseListItemText(trimmed);
      if (item && blockers.length < 8) {
        blockers.push(item);
      }
      continue;
    }

    if (currentSection === 'decisions') {
      const item = parseListItemText(trimmed);
      if (item && decisions.length < 8) {
        decisions.push(item);
      }
      continue;
    }

    if (currentSection === 'focus') {
      if (!focus) {
        const text = parseListItemText(trimmed) ?? cleanMarkdownText(trimmed);
        if (text) focus = text.slice(0, 200);
      }
      continue;
    }

    if (currentSection === 'overview') {
      if (!trimmed.startsWith('>')) {
        const text = cleanMarkdownText(trimmed.replace(/^[-*+]\s+/, ''));
        if (text && overviewLines.length < 3) {
          overviewLines.push(text);
        }
      }
      continue;
    }

    // Outside known sections: collect checkbox modules as a resilient fallback
    const maybeMod = parseModuleLine(trimmed);
    if (maybeMod && fallbackModules.length < 40) {
      fallbackModules.push(maybeMod);
    }
  }

  const finalModules = modules.length > 0 ? modules : fallbackModules;
  const counts = {
    done: 0,
    inProgress: 0,
    blocked: 0,
    todo: 0,
    total: finalModules.length,
  };
  for (const mod of finalModules) {
    if (mod.status === 'done') counts.done++;
    else if (mod.status === 'in_progress') counts.inProgress++;
    else if (mod.status === 'blocked') counts.blocked++;
    else counts.todo++;
  }

  const computedProgress =
    counts.total > 0 ? Math.round((counts.done / counts.total) * 100) : null;
  const progress = explicitProgress ?? computedProgress;
  const overview = overviewLines.length > 0 ? overviewLines.join(' ').slice(0, 400) : null;

  return {
    exists: true,
    file: metaOverrides?.file ?? 'PROJECT_MAP.md',
    hash:
      metaOverrides?.hash ??
      crypto.createHash('sha256').update(content).digest('hex').slice(0, 16),
    mtimeMs: metaOverrides?.mtimeMs ?? null,
    stage,
    progress,
    focus: focus ? focus.slice(0, 200) : null,
    updatedAtText: updatedAtText ? updatedAtText.slice(0, 40) : null,
    overview,
    modules: finalModules,
    nextSteps,
    blockers,
    decisions,
    counts,
  };
}

export function emptyProjectMapSnapshot(): ProjectMapSnapshot {
  return {
    exists: false,
    file: null,
    hash: null,
    mtimeMs: null,
    stage: null,
    progress: null,
    focus: null,
    updatedAtText: null,
    overview: null,
    modules: [],
    nextSteps: [],
    blockers: [],
    decisions: [],
    counts: { done: 0, inProgress: 0, blocked: 0, todo: 0, total: 0 },
  };
}

export function collectProjectMapSnapshot(projectPath: string): ProjectMapSnapshot {
  const raw = findAndReadProjectMap(projectPath);
  if (!raw) return emptyProjectMapSnapshot();
  return parseProjectMapMarkdown(raw.content, {
    file: raw.file,
    hash: raw.hash,
    mtimeMs: raw.mtimeMs,
  });
}

export interface RenderProjectMapInput {
  projectName: string;
  stage?: ProjectStage | null;
  progress?: number | null;
  focus?: string | null;
  overview?: string | null;
  modules?: ProjectMapModule[];
  nextSteps?: string[];
  blockers?: string[];
  decisions?: string[];
  updatedAt?: string;
}

const STATUS_CHECKBOX: Record<ProjectMapModuleStatus, string> = {
  done: '[x]',
  in_progress: '[-]',
  blocked: '[!]',
  todo: '[ ]',
};

export function renderProjectMapMarkdown(input: RenderProjectMapInput): string {
  const today = input.updatedAt ?? new Date().toISOString().slice(0, 10);
  const stage = input.stage ?? 'wip';
  const modules = input.modules ?? [];
  const computedProgress =
    typeof input.progress === 'number' && Number.isFinite(input.progress)
      ? Math.max(0, Math.min(100, Math.round(input.progress)))
      : modules.length > 0
        ? Math.round((modules.filter((m) => m.status === 'done').length / modules.length) * 100)
        : 0;

  const lines: string[] = [];
  lines.push('---');
  lines.push(`stage: ${stage}`);
  lines.push(`progress: ${computedProgress}`);
  if (input.focus?.trim()) {
    lines.push(`focus: ${input.focus.trim().replace(/\r?\n/g, ' ')}`);
  }
  lines.push(`updated_at: ${today}`);
  lines.push('---');
  lines.push('');
  lines.push(`# 项目地图 · ${input.projectName}`);
  lines.push('');
  lines.push('## 一句话状态');
  lines.push(
    input.overview?.trim() ||
      '在这里用 1-2 句通俗的话说明这个项目是做什么的、当前整体做到哪一步了。',
  );
  lines.push('');
  lines.push('## 模块进展');
  if (modules.length > 0) {
    for (const m of modules) {
      const box = STATUS_CHECKBOX[m.status] ?? '[ ]';
      const detail = m.detail?.trim() ? ` — ${m.detail.trim()}` : '';
      lines.push(`- ${box} **${m.name.trim()}**${detail}`);
    }
  } else {
    lines.push('- [x] **基础框架搭建** — 已完成初始目录与核心依赖配置');
    lines.push('- [-] **核心功能开发** — 正在推进中（用 `[-]` 标进行中，`[!]` 标卡点，`[ ]` 标待做）');
    lines.push('- [ ] **联调与验证** — 待开始');
  }
  lines.push('');
  lines.push('## 下一步');
  if (input.nextSteps && input.nextSteps.length > 0) {
    input.nextSteps.slice(0, 5).forEach((step, idx) => {
      lines.push(`${idx + 1}. ${step.trim()}`);
    });
  } else {
    lines.push('1. 补充当前项目的核心模块拆解与状态');
    lines.push('2. 写明下一次对话继续推进的首要任务');
  }

  if (input.blockers && input.blockers.length > 0) {
    lines.push('');
    lines.push('## 当前阻塞');
    for (const b of input.blockers.slice(0, 5)) {
      lines.push(`- ${b.trim()}`);
    }
  }

  if (input.decisions && input.decisions.length > 0) {
    lines.push('');
    lines.push('## 关键决策 / 避坑');
    for (const d of input.decisions.slice(0, 6)) {
      lines.push(`- ${d.trim()}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

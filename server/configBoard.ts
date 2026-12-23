import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  ConfigBoardCounts,
  ConfigBoardItem,
  ConfigBoardManualItem,
  ConfigBoardPayload,
  ConfigBoardSection,
  ConfigBoardStore,
  ConfigBoardTone,
  ProjectCommandDTO,
  ProjectDTO,
} from './types.js';
import type { EnvKeyStatus, ExternalPortInfo } from './runner/inspect.js';

export interface BuildConfigBoardInput {
  project: ProjectDTO;
  envKeys: EnvKeyStatus[];
  detectedCommands: ProjectCommandDTO[];
  manual: ConfigBoardStore;
  externalPorts?: ExternalPortInfo[];
}

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Limits (keep one board build bounded — never walk node_modules / .venv etc.)
// ---------------------------------------------------------------------------

const MAX_DOC_BYTES = 200 * 1024;
const MAX_SCRIPT_BYTES = 64 * 1024;
const MAX_ENV_ITEMS = 30;
const MAX_COMMAND_ITEMS = 20;
const MAX_TOOLCHAIN_ITEMS = 15;
const MAX_FILE_ITEMS = 24;
const MAX_DOCS = 12;
const MAX_SCRIPTS = 12;
const MAX_PYPROJECTS = 6;

const SECTION_TITLES = {
  start: '启动与运行',
  commands: '常用命令',
  env: '环境变量',
  integrations: '接入与外部服务',
  toolchain: '工具链与设备',
  files: '配置文件与目录',
} as const;

// ---------------------------------------------------------------------------
// Store (manual checklist) parsing — tolerant, never throws
// ---------------------------------------------------------------------------

export function parseConfigBoardStore(raw: string | null | undefined): ConfigBoardStore {
  const empty = (): ConfigBoardStore => ({ note: '', items: [] });
  if (typeof raw !== 'string' || !raw.trim()) return empty();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty();
  }

  const record = asRecord(parsed);
  if (!record) return empty();

  const note = typeof record.note === 'string' ? record.note : '';
  const items: ConfigBoardManualItem[] = [];
  const seen = new Set<string>();

  if (Array.isArray(record.items)) {
    for (const entry of record.items) {
      const row = asRecord(entry);
      if (!row) continue;
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id || seen.has(id)) continue;
      const label = typeof row.label === 'string' ? row.label.trim() : '';
      if (!label) continue;

      const createdAt =
        typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) ? row.createdAt : 0;
      const updatedAt =
        typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt)
          ? row.updatedAt
          : createdAt;

      seen.add(id);
      items.push({
        id,
        label,
        value: typeof row.value === 'string' ? row.value : '',
        note: typeof row.note === 'string' && row.note.length > 0 ? row.note : null,
        done: row.done === true,
        createdAt,
        updatedAt,
      });
    }
  }

  return { note, items };
}

export function serializeConfigBoardStore(store: ConfigBoardStore): string {
  const note = store && typeof store.note === 'string' ? store.note : '';
  const items = store && Array.isArray(store.items) ? store.items : [];
  return JSON.stringify({ note, items });
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, Math.max(1, max - 1));
  const space = cut.lastIndexOf(' ');
  if (space > Math.floor(max * 0.55)) {
    return `${cut.slice(0, space).trimEnd()}…`;
  }
  return `${cut.trimEnd()}…`;
}

function slugify(raw: string, maxLength = 48): string {
  const cleaned = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.slice(0, maxLength).replace(/-+$/g, '');
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstLine(text: string | null | undefined): string | null {
  if (!text) return null;
  const line = text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .find(Boolean);
  return line ? line : null;
}

function safeStat(target: string): fs.Stats | null {
  try {
    return fs.statSync(target);
  } catch {
    return null;
  }
}

function isDirectory(target: string): boolean {
  const st = safeStat(target);
  return Boolean(st && st.isDirectory());
}

function isFile(target: string): boolean {
  const st = safeStat(target);
  return Boolean(st && st.isFile());
}

function isExecutableFile(target: string): boolean {
  try {
    const st = fs.statSync(target);
    if (!st.isFile()) return false;
    fs.accessSync(target, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readTextCapped(target: string, maxBytes: number): string | null {
  const st = safeStat(target);
  if (!st || !st.isFile() || st.size > maxBytes) return null;
  try {
    return fs.readFileSync(target, 'utf8');
  } catch {
    return null;
  }
}

function listDirNames(target: string, limit = 400): string[] {
  try {
    return fs
      .readdirSync(target)
      .filter((name) => name !== '.DS_Store')
      .sort((a, b) => a.localeCompare(b))
      .slice(0, limit);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Item + id builder
// ---------------------------------------------------------------------------

interface ItemInit {
  id: string;
  label: string;
  value?: string | null;
  detail?: string | null;
  tone: ConfigBoardTone;
  code?: boolean;
  copyable?: boolean;
  href?: string | null;
}

function makeItem(init: ItemInit): ConfigBoardItem {
  return {
    id: init.id,
    label: init.label,
    value: init.value ?? null,
    detail: init.detail ?? null,
    tone: init.tone,
    code: init.code ?? false,
    copyable: init.copyable ?? false,
    href: init.href ?? null,
  };
}

/** Makes ids unique across the whole board while keeping them deterministic. */
class IdRegistry {
  private readonly ids = new Set<string>();

  take(base: string): string {
    const cleaned = base.replace(/\s+/g, '-');
    let id = cleaned;
    let suffix = 2;
    while (this.ids.has(id)) {
      id = `${cleaned}-${suffix}`;
      suffix += 1;
    }
    this.ids.add(id);
    return id;
  }
}

// ---------------------------------------------------------------------------
// Fenced code block parsing
// ---------------------------------------------------------------------------

interface Fence {
  lang: string;
  content: string;
}

function extractFences(markdown: string): Fence[] {
  const lines = markdown.split(/\r?\n/);
  const fences: Fence[] = [];
  let open: { char: string; len: number; lang: string; lines: string[] } | null = null;

  for (const line of lines) {
    if (!open) {
      const match = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/);
      if (match) {
        open = {
          char: match[1][0],
          len: match[1].length,
          lang: (match[2] || '').toLowerCase(),
          lines: [],
        };
      }
      continue;
    }

    const closing = new RegExp(`^\\s*${open.char === '`' ? '`' : '~'}{${open.len},}\\s*$`);
    if (closing.test(line)) {
      fences.push({ lang: open.lang, content: open.lines.join('\n') });
      open = null;
    } else {
      open.lines.push(line);
    }
  }
  // An unterminated fence at EOF is still treated as a block (READMEs are messy).
  if (open) fences.push({ lang: open.lang, content: open.lines.join('\n') });
  return fences;
}

// ---------------------------------------------------------------------------
// Facts: docs, scripts, manifests, firmware scan, MCP snippets
// ---------------------------------------------------------------------------

interface DocFile {
  rel: string;
  name: string;
  content: string;
}

interface ScriptFile {
  rel: string;
  name: string;
  content: string;
}

interface PyprojectInfo {
  rel: string;
  content: string;
  scripts: Array<{ name: string; target: string }>;
  requiresPython: string | null;
}

interface FirmwareScan {
  dirs: string[];
  inos: string[];
  headers: Array<{ rel: string; name: string }>;
}

interface McpSnippet {
  name: string;
  config: unknown;
  sourceRel: string;
}

interface ProjectFacts {
  root: string | null;
  exists: boolean;
  rootNames: string[];
  docs: DocFile[];
  shellScripts: ScriptFile[];
  pyprojects: PyprojectInfo[];
  packageScripts: Record<string, string> | null;
  firmware: FirmwareScan;
  mcpSnippets: McpSnippet[];
}

const README_CANDIDATES = ['README.md', 'README.MD', 'readme.md', 'README', 'README.txt'];
const DOC_CANDIDATES = ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md'];

function loadDocs(root: string, rootNames: string[]): DocFile[] {
  const docs: DocFile[] = [];
  const readme =
    README_CANDIDATES.find((name) => rootNames.includes(name)) ??
    rootNames.find((name) => /^readme(?:\.[a-z0-9]+)?$/i.test(name));

  const ordered: string[] = [];
  if (readme) ordered.push(readme);
  for (const name of DOC_CANDIDATES) if (rootNames.includes(name)) ordered.push(name);

  const seen = new Set<string>();
  for (const name of ordered) {
    if (seen.has(name)) continue;
    seen.add(name);
    const content = readTextCapped(path.join(root, name), MAX_DOC_BYTES);
    if (content !== null) docs.push({ rel: name, name, content });
  }

  const docsDir = path.join(root, 'docs');
  if (isDirectory(docsDir)) {
    const names = listDirNames(docsDir)
      .filter((name) => /\.(?:md|mdx|markdown)$/i.test(name))
      .slice(0, 8);
    for (const name of names) {
      const content = readTextCapped(path.join(docsDir, name), MAX_DOC_BYTES);
      if (content !== null) {
        docs.push({ rel: `docs/${name}`, name, content });
      }
    }
  }

  return docs.slice(0, MAX_DOCS);
}

function loadShellScripts(root: string, rootNames: string[]): ScriptFile[] {
  const out: ScriptFile[] = [];
  const seen = new Set<string>();
  const add = (rel: string) => {
    if (seen.has(rel) || out.length >= MAX_SCRIPTS) return;
    const content = readTextCapped(path.join(root, rel), MAX_SCRIPT_BYTES);
    if (content === null) return;
    seen.add(rel);
    out.push({ rel, name: path.basename(rel), content });
  };

  for (const name of rootNames) {
    if (/\.(?:sh|bash)$/i.test(name) && isFile(path.join(root, name))) add(name);
  }
  const scriptsDir = path.join(root, 'scripts');
  if (isDirectory(scriptsDir)) {
    for (const name of listDirNames(scriptsDir)) {
      if (/\.(?:sh|bash)$/i.test(name) && isFile(path.join(scriptsDir, name))) {
        add(`scripts/${name}`);
      }
    }
  }
  return out;
}

function parseTomlScripts(text: string): Array<{ name: string; target: string }> {
  const out: Array<{ name: string; target: string }> = [];
  let inScripts = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const section = line.match(/^\[\s*([^\]]+?)\s*\]$/);
    if (section) {
      const name = section[1].trim();
      inScripts =
        name === 'project.scripts' ||
        name === 'project.entry-points.console_scripts' ||
        name === 'project.entry-points."console_scripts"';
      continue;
    }
    if (!inScripts) continue;

    const match = line.match(/^["']?([A-Za-z0-9_.-]+)["']?\s*=\s*["']([^"']+)["']/);
    if (match) out.push({ name: match[1], target: match[2] });
  }
  return out;
}

function parseRequiresPython(text: string): string | null {
  const match = text.match(/^\s*requires-python\s*=\s*["']([^"']+)["']/m);
  return match ? match[1].trim() : null;
}

function loadPyprojects(root: string, rootNames: string[]): PyprojectInfo[] {
  const rels: string[] = [];
  if (rootNames.includes('pyproject.toml')) rels.push('pyproject.toml');

  const skip = new Set([
    'node_modules',
    '.git',
    '.venv',
    'venv',
    'dist',
    'build',
    '__pycache__',
    '.next',
    '.cache',
    'coverage',
    '.tools',
    '.models',
    '.build',
    '.turbo',
  ]);
  let scanned = 0;
  for (const name of rootNames) {
    if (scanned >= 20) break;
    if (name.startsWith('.') || skip.has(name)) continue;
    const abs = path.join(root, name);
    if (!isDirectory(abs)) continue;
    scanned += 1;
    if (isFile(path.join(abs, 'pyproject.toml'))) rels.push(`${name}/pyproject.toml`);
  }

  const out: PyprojectInfo[] = [];
  for (const rel of rels.slice(0, MAX_PYPROJECTS)) {
    const content = readTextCapped(path.join(root, rel), 128 * 1024);
    if (content === null) continue;
    out.push({
      rel,
      content,
      scripts: parseTomlScripts(content),
      requiresPython: parseRequiresPython(content),
    });
  }
  return out;
}

function loadPackageScripts(root: string, rootNames: string[]): Record<string, string> | null {
  if (!rootNames.includes('package.json')) return null;
  const raw = readTextCapped(path.join(root, 'package.json'), 256 * 1024);
  if (!raw) return null;
  try {
    const parsed = asRecord(JSON.parse(raw));
    const scripts = asRecord(parsed?.scripts);
    if (!scripts) return null;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(scripts)) {
      if (typeof value === 'string') out[key] = value;
    }
    return out;
  } catch {
    return null;
  }
}

function scanFirmware(root: string): FirmwareScan {
  const scan: FirmwareScan = { dirs: [], inos: [], headers: [] };
  const firmwareDir = path.join(root, 'firmware');
  if (!isDirectory(firmwareDir)) return scan;

  const walk = (abs: string, rel: string, depth: number) => {
    if (depth > 3 || scan.inos.length + scan.headers.length > 30) return;
    let hasIno = false;
    for (const name of listDirNames(abs, 120)) {
      if (name.startsWith('.') || name === '__pycache__' || name === 'node_modules') continue;
      const childAbs = path.join(abs, name);
      const childRel = `${rel}/${name}`;
      if (isDirectory(childAbs)) {
        if (depth < 3) walk(childAbs, childRel, depth + 1);
      } else if (name.toLowerCase().endsWith('.ino')) {
        scan.inos.push(childRel);
        hasIno = true;
      } else if (/\.(?:h|hpp)$/i.test(name)) {
        scan.headers.push({ rel: childRel, name });
      }
    }
    if (hasIno) scan.dirs.push(rel);
  };

  walk(firmwareDir, 'firmware', 0);
  scan.dirs.sort((a, b) => a.length - b.length || a.localeCompare(b));
  scan.inos.sort();
  scan.headers.sort((a, b) => a.rel.localeCompare(b.rel));
  return scan;
}

/** Collect every `mcpServers` map found in a parsed JSON value (depth-limited). */
function collectMcpServers(
  value: unknown,
  out: Array<{ name: string; config: unknown }>,
  depth = 0,
): void {
  if (depth > 6) return;
  if (Array.isArray(value)) {
    for (const item of value) collectMcpServers(item, out, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;

  for (const [key, child] of Object.entries(record)) {
    if (key === 'mcpServers') {
      const servers = asRecord(child);
      if (servers) {
        for (const [name, config] of Object.entries(servers)) out.push({ name, config });
      }
      continue;
    }
    collectMcpServers(child, out, depth + 1);
  }
}

function mergeMcpFound(
  parsed: unknown,
  sourceRel: string,
  names: Set<string>,
  out: McpSnippet[],
): void {
  const found: Array<{ name: string; config: unknown }> = [];
  collectMcpServers(parsed, found);
  for (const item of found) {
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || names.has(name)) continue;
    names.add(name);
    out.push({ name, config: item.config, sourceRel });
  }
}

function loadMcpSnippets(docs: DocFile[], root: string): McpSnippet[] {
  const out: McpSnippet[] = [];
  const names = new Set<string>();

  for (const doc of docs) {
    for (const fence of extractFences(doc.content)) {
      const lang = fence.lang.toLowerCase();
      const trimmed = fence.content.trim();
      if (!trimmed.includes('mcpServers')) continue;
      // JSON fenced blocks only; an untagged block is accepted when it is clearly JSON.
      if (lang !== 'json' && lang !== 'jsonc' && !(lang === '' && trimmed.startsWith('{'))) continue;
      try {
        mergeMcpFound(JSON.parse(trimmed), doc.rel, names, out);
      } catch {
        // Invalid JSON fenced blocks are skipped.
      }
    }
  }

  const mcpFileRaw = readTextCapped(path.join(root, '.mcp.json'), 64 * 1024);
  if (mcpFileRaw) {
    try {
      mergeMcpFound(JSON.parse(mcpFileRaw), '.mcp.json', names, out);
    } catch {
      // skip invalid .mcp.json
    }
  }

  return out;
}

function loadProjectFacts(project: ProjectDTO): ProjectFacts {
  const rawPath = typeof project?.path === 'string' ? project.path.trim() : '';
  const root = rawPath ? path.resolve(rawPath) : null;
  const empty: ProjectFacts = {
    root,
    exists: false,
    rootNames: [],
    docs: [],
    shellScripts: [],
    pyprojects: [],
    packageScripts: null,
    firmware: { dirs: [], inos: [], headers: [] },
    mcpSnippets: [],
  };
  if (!root) return empty;

  const st = safeStat(root);
  if (!st || !st.isDirectory()) return empty;

  const rootNames = listDirNames(root);
  const docs = loadDocs(root, rootNames);
  const shellScripts = loadShellScripts(root, rootNames);
  const pyprojects = loadPyprojects(root, rootNames);
  const packageScripts = loadPackageScripts(root, rootNames);
  const firmware = scanFirmware(root);
  const mcpSnippets = loadMcpSnippets(docs, root);

  return {
    root,
    exists: true,
    rootNames,
    docs,
    shellScripts,
    pyprojects,
    packageScripts,
    firmware,
    mcpSnippets,
  };
}

// ---------------------------------------------------------------------------
// 1. start — startup & current run state
// ---------------------------------------------------------------------------

const START_DESCRIPTION = '启动入口、预览地址与当前运行状态';
const START_EMPTY_TEXT = '暂未识别到启动方式，可在「运行与日志」里手动填写启动命令。';

/** Markdown prose with fenced code blocks removed (examples/comments are not "documented addresses"). */
function docProse(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const kept: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  for (const line of lines) {
    if (fenceChar === null) {
      const open = line.match(/^\s*(`{3,}|~{3,})/);
      if (open) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      kept.push(line);
    } else {
      const close = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      if (close.test(line)) fenceChar = null;
    }
  }
  return kept.join('\n');
}

function findReadmeLocalUrl(docs: DocFile[]): { url: string; docRel: string } | null {
  const urlRe =
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#][^\s`"'<>)\]]*)?/i;
  for (const doc of docs) {
    const match = docProse(doc.content).match(urlRe);
    if (!match) continue;
    const url = match[0].replace(/[.,;:!?，。；：、）)】\]}>'"]+$/u, '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { url, docRel: doc.rel };
      }
    } catch {
      // keep looking
    }
  }
  return null;
}

function buildStartSection(
  input: BuildConfigBoardInput,
  facts: ProjectFacts,
  ids: IdRegistry,
): ConfigBoardSection {
  const items: ConfigBoardItem[] = [];
  const project = input.project;
  const runCommand = normalizeText(project?.runCommand);
  const detectedRunCommand = normalizeText(project?.detectedRunCommand);
  const previewUrl = normalizeText(project?.previewUrl);
  const runtime = project?.runtime;
  const runtimeUrl = normalizeText(runtime?.url);
  const runtimeRunning = runtime?.running === true;

  if (runCommand) {
    items.push(
      makeItem({
        id: ids.take('start:run-command'),
        label: '启动命令',
        value: runCommand,
        detail: '手动设置',
        tone: 'ready',
        code: true,
        copyable: true,
      }),
    );
  }

  if (detectedRunCommand && detectedRunCommand !== runCommand) {
    items.push(
      makeItem({
        id: ids.take('start:detected-run-command'),
        label: '自动识别启动命令',
        value: detectedRunCommand,
        detail: '来自项目清单/自动识别',
        tone: 'ready',
        code: true,
        copyable: true,
      }),
    );
  }

  if (previewUrl) {
    items.push(
      makeItem({
        id: ids.take('start:preview-url'),
        label: '预览地址',
        value: previewUrl,
        detail: '项目配置的预览地址',
        tone: 'ready',
        code: true,
        copyable: true,
        href: previewUrl,
      }),
    );
  }

  if (runtimeUrl && runtimeUrl !== previewUrl) {
    items.push(
      makeItem({
        id: ids.take('start:runtime-url'),
        label: '运行地址',
        value: runtimeUrl,
        detail: runtimeRunning ? '当前运行进程的访问地址' : '最近一次运行进程的访问地址',
        tone: runtimeRunning ? 'ready' : 'info',
        code: true,
        copyable: true,
        href: runtimeUrl,
      }),
    );
  }

  if (runtimeRunning) {
    const parts: string[] = [];
    if (typeof runtime?.pid === 'number' && Number.isFinite(runtime.pid)) {
      parts.push(`PID ${runtime.pid}`);
    }
    if (runtime?.command) parts.push(String(runtime.command));
    if (runtime?.url) parts.push(String(runtime.url));
    items.push(
      makeItem({
        id: ids.take('start:runtime-status'),
        label: '运行状态',
        value: '运行中',
        detail: parts.length > 0 ? parts.join(' · ') : null,
        tone: 'ready',
        code: false,
        copyable: false,
      }),
    );
  }

  // Local services started outside AI-Center (e.g. the robot's stackchan-voice
  // daemon) still tell the user what is currently running for this project.
  const externalPorts = Array.isArray(input.externalPorts) ? input.externalPorts : [];
  const seenUrls = new Set(
    items.flatMap((item) => [item.href, item.value].filter((v): v is string => Boolean(v))),
  );
  for (const portInfo of externalPorts) {
    if (!portInfo || typeof portInfo.port !== 'number') continue;
    if (typeof process.pid === 'number' && portInfo.pid === process.pid) continue;
    const url = portInfo.url || `http://127.0.0.1:${portInfo.port}`;
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    items.push(
      makeItem({
        id: ids.take(`start:external-port:${portInfo.port}`),
        label: `外部运行中的端口 · ${portInfo.port}`,
        value: `127.0.0.1:${portInfo.port}`,
        detail: `${portInfo.command || '本地进程'} · PID ${portInfo.pid} · 本地监听，不是通过展架启动的进程（是否为网页服务可在「运行与日志」查看）`,
        tone: 'ready',
        code: true,
        copyable: true,
        // External listeners are not necessarily HTTP (e.g. robot's voice
        // daemon is a JSON-lines TCP hub), so never turn them into a web link.
        href: null,
      }),
    );
  }

  if (!previewUrl && !runtimeUrl) {
    const localUrl = findReadmeLocalUrl(facts.docs);
    if (localUrl && localUrl.url !== runtimeUrl) {
      items.push(
        makeItem({
          id: ids.take('start:readme-url'),
          label: '文档中的本地地址',
          value: localUrl.url,
          detail: `来自 ${localUrl.docRel} · 文档中提及的本地访问地址`,
          tone: 'info',
          code: true,
          copyable: true,
          href: localUrl.url,
        }),
      );
    }
  }

  // CLI / MCP style tools (car-computer-use, robot) have no single long-running
  // "start" command. Give the first actionable README command as an entry hint
  // instead of leaving the whole section empty.
  if (!runCommand && !detectedRunCommand) {
    const docCommand = extractDocCommands(facts.docs).find(
      (command) =>
        !/^(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\b/i.test(command.command) &&
        !/^(?:pip3?|uv)\s+(?:install|add)\b/i.test(command.command) &&
        !/^brew\s+install\b/i.test(command.command),
    );
    if (docCommand) {
      items.push(
        makeItem({
          id: ids.take('start:doc-entry'),
          label: `推荐入口 · ${docCommand.label}`,
          value: docCommand.command,
          detail: `来自 ${docCommand.docRel} · 这个项目是 CLI / MCP 工具，先运行这条命令确认状态`,
          tone: 'info',
          code: true,
          copyable: true,
        }),
      );
    }
  }

  return {
    id: 'start',
    title: SECTION_TITLES.start,
    description: START_DESCRIPTION,
    items,
    emptyText:
      items.length === 0
        ? '这个项目看起来是 CLI / MCP 工具，没有单一启动命令；展开下方「常用命令」查看用法，或在「运行与日志」里填写启动命令。'
        : START_EMPTY_TEXT,
  };
}

// ---------------------------------------------------------------------------
// 2. commands — manifests, pyproject entry points, scripts, README quick start
// ---------------------------------------------------------------------------

const COMMAND_LABEL_CN: Record<string, string> = {
  dev: '开发模式',
  'dev:server': '后端开发',
  'dev:web': '前端开发',
  'dev:client': '前端开发',
  'dev:api': '后端开发',
  start: '启动服务',
  serve: '启动服务',
  preview: '预览',
  build: '构建',
  'build:server': '构建后端',
  'build:web': '构建前端',
  test: '测试',
  lint: '代码检查',
  typecheck: '类型检查',
  check: '检查',
  run: '运行',
};

function friendlyCommandLabel(raw: string): string {
  const key = raw.trim();
  if (!key) return '命令';
  const cn = COMMAND_LABEL_CN[key] ?? COMMAND_LABEL_CN[key.toLowerCase()];
  return cn ? `${cn} · ${key}` : key;
}

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'shellsession', 'fish']);

function hasPlaceholder(command: string): boolean {
  const cmd = command.trim();
  if (/<[A-Za-z_][^<>]*>/.test(cmd)) return true; // <your-key>, <device>
  if (/\byour[-_ ]?(?:api[-_ ]?)?key\b/i.test(cmd)) return true;
  if (/\bYOUR_[A-Z0-9_]+\b/.test(cmd)) return true;
  if (/(?:^|\s|=)\.\.\.(?=\s|$)/.test(cmd)) return true;
  if (/(?:^|\s)…(?=\s|$)/.test(cmd)) return true;
  if (/\b(?:sk-[a-z]*x{3,}|x{4,}|changeme|placeholder)\b/i.test(cmd)) return true;
  return false;
}

function commentLabel(raw: string): string {
  let text = raw.replace(/^\s*#+\s?/, '').trim();
  text = text.replace(/^\d+\s*[.)、:：]\s*/, '');
  text = text.replace(/^[-*•]\s*/, '');
  text = text.replace(/[（(][^（）()]*[）)]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  text = text.replace(/^[.…\s-]+/, '').replace(/[：:]\s*$/, '').trim();
  if (!text) return '';
  return clip(text, 44);
}

function deriveCommandLabel(command: string): string {
  const tokens = command.split(' ').filter(Boolean);
  let index = 0;
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index += 1;
  const rest = tokens.slice(index);
  if (rest.length === 0) return 'README 命令';

  const exe = path.basename(rest[0].replace(/^['"]|['"]$/g, '')) || rest[0];
  const args = rest.slice(1).filter((arg) => !arg.startsWith('-'));

  if (/^(?:python[0-9.]*|node)$/.test(exe) && rest[1] === '-m' && rest[2]) {
    const moduleName = rest[2].replace(/^['"]|['"]$/g, '');
    const next = rest[3] && !rest[3].startsWith('-') ? rest[3] : '';
    return clip(next ? `${moduleName} ${next}` : moduleName, 48);
  }

  if (exe === 'npm' || exe === 'pnpm' || exe === 'yarn') {
    const take = rest.slice(1, rest[1] === 'run' ? 4 : 3).join(' ');
    if (take) return clip(take, 48);
  }

  return clip([exe, ...args.slice(0, 2)].join(' '), 48);
}

function sanitizeShellCommand(input: string): string | null {
  let cmd = input.trim();
  if (!cmd) return null;
  cmd = cmd.replace(/^(?:\$|❯|>)\s+/, '');

  // `export KEY=value`, `set -e`, plain assignment-only lines are not runnable commands.
  if (/^(?:export|unset|declare|typeset|local|readonly|set)\b/.test(cmd)) return null;
  if (/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)\s*)+$/.test(cmd)) return null;
  if (/^(?:cd|pushd|popd)\b/.test(cmd)) return null;
  if (/^git\s+clone\b/.test(cmd)) return null;
  if (/^(?:echo|printf)\b/.test(cmd)) return null;
  if (/^[{\[]/.test(cmd)) return null;
  if (/^https?:\/\//i.test(cmd)) return null;
  if (hasPlaceholder(cmd)) return null;

  cmd = cmd.replace(/\s+/g, ' ').trim();
  if (cmd.length < 2 || cmd.length > 300) return null;
  return cmd;
}

interface ParsedReadmeCommand {
  label: string;
  command: string;
}

function parseShellBlockCommands(content: string): ParsedReadmeCommand[] {
  const lines = content.split(/\r?\n/);
  const out: ParsedReadmeCommand[] = [];
  let comment: string | null = null;
  let index = 0;

  while (index < lines.length) {
    let line = lines[index].trim();
    index += 1;

    if (!line) {
      comment = null;
      continue;
    }
    if (line.startsWith('#')) {
      comment = line;
      continue;
    }

    // Join backslash-continued commands into one line.
    while (line.endsWith('\\') && index < lines.length) {
      line = `${line.slice(0, -1).trimEnd()} ${lines[index].trim()}`;
      index += 1;
    }

    const labelFromComment = comment ? commentLabel(comment) : '';
    comment = null;

    const command = sanitizeShellCommand(line);
    if (!command) continue;

    out.push({
      label: labelFromComment || deriveCommandLabel(command),
      command,
    });
  }

  return out;
}

interface DocCommand {
  label: string;
  command: string;
  docRel: string;
}

function extractDocCommands(docs: DocFile[]): DocCommand[] {
  const out: DocCommand[] = [];
  const seen = new Set<string>();

  for (const doc of docs) {
    for (const fence of extractFences(doc.content)) {
      if (!SHELL_LANGS.has(fence.lang)) continue;
      for (const parsed of parseShellBlockCommands(fence.content)) {
        const key = parsed.command.replace(/\s+/g, ' ').trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ label: parsed.label, command: key, docRel: doc.rel });
      }
    }
  }

  return out;
}

function scriptRole(fileName: string): string {
  const name = fileName.toLowerCase();
  const firmware = /firmware|arduino|sketch|esp32/.test(name);
  if (/flash|upload|burn/.test(name)) return firmware ? '固件烧录脚本' : '烧录 / 上传脚本';
  if (/build|compile/.test(name)) return firmware ? '固件构建脚本' : '构建脚本';
  if (/generate|gen_|asset|bloub/.test(name)) return '固件素材生成脚本';
  if (/install|setup|bootstrap|init/.test(name)) return '安装 / 初始化脚本';
  if (/deploy|release|publish/.test(name)) return '部署 / 发布脚本';
  if (/test|check|lint/.test(name)) return '检查 / 测试脚本';
  if (/start|run|serve|dev/.test(name)) return '启动脚本';
  if (/download|fetch|pull/.test(name)) return '资源下载脚本';
  if (/clean|reset/.test(name)) return '清理脚本';
  return '项目脚本';
}

function isExecutableScript(root: string, rel: string, content: string): boolean {
  if (isExecutableFile(path.join(root, rel))) return true;
  return content.startsWith('#!');
}

function slugifyCommand(command: string): string {
  return slugify(command, 56);
}

/** Find an installed console script inside a project venv (root or nested). */
function findVenvBin(facts: ProjectFacts, name: string): string | null {
  if (!facts.root) return null;
  const venvRoots = new Set<string>(['.venv']);
  for (const pyproject of facts.pyprojects) {
    const dir = path.dirname(pyproject.rel);
    venvRoots.add(dir === '.' ? '.venv' : path.join(dir, '.venv'));
  }
  for (const venv of venvRoots) {
    const candidate = path.join(facts.root, venv, 'bin', name);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function buildCommandsSection(
  input: BuildConfigBoardInput,
  facts: ProjectFacts,
  ids: IdRegistry,
): ConfigBoardSection {
  const items: ConfigBoardItem[] = [];
  const seen = new Set<string>();

  const add = (idBase: string, label: string, value: string, detail: string): boolean => {
    if (items.length >= MAX_COMMAND_ITEMS) return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    const key = trimmed.replace(/\s+/g, ' ');
    if (seen.has(key)) return false;
    seen.add(key);
    items.push(
      makeItem({
        id: ids.take(idBase),
        label: label.trim() || '命令',
        value: trimmed,
        detail,
        tone: 'info',
        code: true,
        copyable: true,
      }),
    );
    return true;
  };

  // 1) User-defined custom commands (the curated "my shortcuts" list).
  const customCommands = Array.isArray(input.project?.commands) ? input.project.commands : [];
  customCommands.forEach((command, index) => {
    if (!command || typeof command.command !== 'string' || !command.command.trim()) return;
    const rawLabel = typeof command.label === 'string' ? command.label.trim() : '';
    const label = rawLabel || '自定义命令';
    const base =
      slugify(rawLabel) || slugify(command.command) || `item-${index + 1}`;
    add(`cmd:custom:${base}`, label, command.command, '自定义');
  });

  // 2) Auto-detected manifest commands (`detectProjectCommands` output).
  const detectedCommands = Array.isArray(input.detectedCommands) ? input.detectedCommands : [];
  for (const command of detectedCommands) {
    if (!command || typeof command.command !== 'string' || !command.command.trim()) continue;
    const rawLabel = typeof command.label === 'string' ? command.label.trim() : '';
    const label = friendlyCommandLabel(rawLabel);
    let detail = '来自项目清单';
    if (facts.packageScripts && rawLabel && rawLabel in facts.packageScripts) {
      const script = facts.packageScripts[rawLabel];
      detail = script.trim() ? `来自 package.json · ${clip(script, 80)}` : '来自 package.json';
    } else if (facts.packageScripts && /^(?:npm|pnpm|yarn|bun|npx)\b/.test(command.command.trim())) {
      detail = '来自 package.json';
    }
    add(
      `cmd:detected:${slugify(rawLabel) || slugify(command.command) || 'item'}`,
      label,
      command.command,
      detail,
    );
  }

  // 3) Python console-script entry points from pyproject `[project.scripts]`.
  for (const pyproject of facts.pyprojects) {
    for (const entry of pyproject.scripts) {
      const name = entry.name.trim();
      if (!name) continue;
      const installed = findVenvBin(facts, name);
      const value = installed ?? name;
      const detail = installed
        ? `安装后可用的 CLI 入口 · 已安装到 .venv/bin · ${pyproject.rel} [project.scripts]`
        : `安装后可用的 CLI 入口 · ${pyproject.rel} [project.scripts]`;
      add(`cmd:cli:${slugify(name) || 'entry'}`, `CLI · ${name}`, value, detail);
    }
  }

  // 4) Executable project scripts (root *.sh + scripts/*.sh).
  if (facts.root) {
    for (const script of facts.shellScripts) {
      if (!isExecutableScript(facts.root, script.rel, script.content)) continue;
      add(
        `cmd:script:${slugify(script.name.replace(/\.(?:sh|bash)$/i, '')) || 'script'}`,
        `脚本 · ${script.name}`,
        `./${script.rel}`,
        '项目脚本',
      );
    }
  }

  // 5) Quick-start commands copied out of README / AGENTS / GEMINI bash fences.
  for (const docCommand of extractDocCommands(facts.docs)) {
    add(
      `cmd:readme:${slugifyCommand(docCommand.command) || 'command'}`,
      docCommand.label || deriveCommandLabel(docCommand.command),
      docCommand.command,
      `来自 ${docCommand.docRel}`,
    );
  }

  return {
    id: 'commands',
    title: SECTION_TITLES.commands,
    description: '安装、开发、构建、测试等常用命令',
    items,
    emptyText: '暂未识别到常用命令，可以在 README 或 package.json 的 scripts 里补充。',
  };
}

// ---------------------------------------------------------------------------
// 3. env — KEY NAMES ONLY. Values are never read from .env and never emitted.
// ---------------------------------------------------------------------------

interface DiscoveredEnv {
  key: string;
  sourceRel: string;
  kind: 'doc' | 'script';
  defaultValue: string | null;
}

/**
 * Shell internals, common OS variables and acronyms that are not project config.
 * (Env keys from `.env` files are NOT filtered — those are authoritative.)
 */
const ENV_NAME_BLOCKLIST = new Set<string>([
  'PATH',
  'HOME',
  'PWD',
  'OLDPWD',
  'SHELL',
  'USER',
  'LOGNAME',
  'TERM',
  'TERM_PROGRAM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'IFS',
  'PS1',
  'PS2',
  'PS3',
  'PS4',
  'UID',
  'EUID',
  'PPID',
  'SHLVL',
  'RANDOM',
  'SECONDS',
  'LINENO',
  'HOSTNAME',
  'HOSTTYPE',
  'OSTYPE',
  'MACHTYPE',
  'BASH',
  'ZSH',
  'SH',
  'BASH_ENV',
  'BASH_VERSION',
  'BASH_VERSINFO',
  'BASH_SOURCE',
  'BASH_LINENO',
  'BASH_ARGC',
  'BASH_ARGV',
  'BASH_COMMAND',
  'BASH_SUBSHELL',
  'BASH_REMATCH',
  'BASHOPTS',
  'SHELLOPTS',
  'FUNCNAME',
  'PIPESTATUS',
  'DIRSTACK',
  'GROUPS',
  'COMP_WORDS',
  'COMP_CWORD',
  'COMP_LINE',
  'COMP_POINT',
  'HISTFILE',
  'HISTSIZE',
  'HISTCONTROL',
  'COLORTERM',
  'EDITOR',
  'VISUAL',
  'PAGER',
  'MAIL',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  'SSH_AUTH_SOCK',
  'SSH_CONNECTION',
  'DISPLAY',
  'VIRTUAL_ENV',
  'VIRTUAL_ENV_PROMPT',
  'PYTHONPATH',
  'PYTHONHOME',
  'NODE_PATH',
  'NVM_DIR',
  'NVM_BIN',
  'SDKMAN_DIR',
  'ROOT_DIR',
  'SCRIPT_DIR',
  'CURRENT_DIR',
  'BUILD_DIR',
  'SKETCH_DIR',
  'OUTPUT_DIR',
  'PROJECT_ROOT',
  'APP_ROOT',
  'REPO_ROOT',
  'ESPTOOL_BIN',
  'FQBN',
  // Hardware / framework acronyms that sometimes appear as `FOO=bar` in docs.
  'PSRAM',
  'ESP32',
  'ESP32S3',
  'GPIO',
  'UART',
  'I2C',
  'SPI',
  'PWM',
  'RGB',
  'LED',
  'NFC',
  'IMU',
  'AAOS',
  'ADB',
  'AVD',
  'CDC',
  'JTAG',
  // Plain English words that are not project env keys.
  'KEY',
  'VALUE',
  'SECRET',
  'PASSWORD',
  'PASSWD',
  'TOKEN',
  'EXAMPLE',
  'FOO',
  'BAR',
  'BAZ',
  'TODO',
  'NOTE',
  'README',
  'AGENTS',
  'GEMINI',
  'CLAUDE',
  'JSON',
  'MCP',
  'API',
  'URL',
  'CLI',
  'USB',
  'HTTP',
  'HTTPS',
  'HTML',
  'CSS',
  'SQL',
  'SDK',
  'OS',
  'AI',
  'UI',
  'ID',
  'OK',
  'ERROR',
  'WARN',
  'INFO',
]);

function isEnvName(raw: string): boolean {
  if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(raw)) return false;
  if (ENV_NAME_BLOCKLIST.has(raw)) return false;
  if (raw.startsWith('BASH_') || raw.startsWith('LC_') || raw.startsWith('XDG_')) return false;
  return true;
}

function isSensitiveEnvKey(key: string): boolean {
  return /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH|COOKIE)(?:_|$)/i.test(key);
}

/** Extract env keys from fenced code blocks of one doc. */
function extractEnvFromFences(doc: DocFile): Array<{ key: string; defaultValue: string | null }> {
  const out: Array<{ key: string; defaultValue: string | null }> = [];
  const seen = new Set<string>();
  const add = (rawKey: string, defaultValue: string | null) => {
    const key = rawKey.trim();
    if (!isEnvName(key) || seen.has(key)) return;
    seen.add(key);
    out.push({ key, defaultValue });
  };

  for (const fence of extractFences(doc.content)) {
    for (const line of fence.content.split(/\r?\n/)) {
      const assign = /(?:^|[\s;|&(])(?:export\s+)?([A-Z][A-Z0-9_]{1,39})\s*=/g;
      let match: RegExpExecArray | null;
      while ((match = assign.exec(line)) !== null) add(match[1], null);

      const subst = /\$\{([A-Z][A-Z0-9_]{1,39})(?::-([^}]*))?\}/g;
      while ((match = subst.exec(line)) !== null) {
        add(match[1], match[2] !== undefined && match[2].trim() !== '' ? match[2].trim() : null);
      }
    }
  }
  return out;
}

function isEnvHeading(text: string): boolean {
  const plain = text.replace(/[`*_]/g, '');
  return /(?:环境变量|环境配置|环境设置|\benv\b|environment)/i.test(plain);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
}

/** Env keys documented in markdown tables under an env-ish heading. */
function extractEnvFromTables(doc: DocFile): Array<{ key: string; defaultValue: string | null }> {
  const out: Array<{ key: string; defaultValue: string | null }> = [];
  const seen = new Set<string>();
  const lines = doc.content.split(/\r?\n/);
  let envHeadingLevel = 0;
  let inTable = false;

  const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);

  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      if (envHeadingLevel > 0 && level <= envHeadingLevel) envHeadingLevel = 0;
      if (envHeadingLevel === 0 && isEnvHeading(heading[2])) envHeadingLevel = level;
      inTable = false;
      continue;
    }
    if (envHeadingLevel === 0) continue;
    if (!isRow(line)) {
      inTable = false;
      continue;
    }

    const cells = splitTableRow(line);
    if (isSeparatorRow(cells)) continue;
    if (!inTable) {
      inTable = true; // first row is the table header
      continue;
    }
    if (cells.length === 0) continue;

    const first = cells[0] ?? '';
    const keyMatch = first.match(/`([^`]+)`/) ?? first.match(/^([A-Z][A-Z0-9_]{1,39})$/);
    if (!keyMatch) continue;
    const key = keyMatch[1].trim();
    if (!isEnvName(key) || seen.has(key)) continue;

    let defaultValue: string | null = null;
    if (cells.length > 1) {
      const candidate = cells[1].replace(/[`*]/g, '').trim();
      if (candidate && !/^(?:-|—|–|无|N\/A|none|空|\(空\))$/i.test(candidate)) {
        defaultValue = candidate;
      }
    }
    seen.add(key);
    out.push({ key, defaultValue });
  }

  return out;
}

/** Env keys documented in a doc: code fences first, then markdown tables. */
function extractEnvFromDoc(doc: DocFile): Array<{ key: string; defaultValue: string | null }> {
  const out: Array<{ key: string; defaultValue: string | null }> = [];
  const seen = new Set<string>();
  for (const found of [...extractEnvFromFences(doc), ...extractEnvFromTables(doc)]) {
    if (seen.has(found.key)) continue;
    seen.add(found.key);
    out.push(found);
  }
  return out;
}

/**
 * Env keys a shell script lets the user override: `${VAR:-default}`, `${VAR}`
 * when VAR is not a script-local assignment, and `export VAR=`.
 */
function extractEnvFromScript(content: string): Array<{ key: string; defaultValue: string | null }> {
  const assigned = new Set<string>();
  const exported = new Set<string>();
  const assignRe = /^[ \t]*(export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=/gm;
  let match: RegExpExecArray | null;
  while ((match = assignRe.exec(content)) !== null) {
    assigned.add(match[2]);
    if (match[1]) exported.add(match[2]);
  }

  const order: string[] = [];
  const defaults = new Map<string, string | null>();
  const add = (rawKey: string, defaultValue: string | null) => {
    const key = rawKey.trim();
    if (!isEnvName(key) || defaults.has(key)) return;
    defaults.set(key, defaultValue);
    order.push(key);
  };

  const defaultRe = /\$\{([A-Z][A-Z0-9_]*)(?::?-|=)([^}]*)\}/g;
  while ((match = defaultRe.exec(content)) !== null) {
    const def = match[2] !== undefined ? match[2].trim() : '';
    add(match[1], def || null);
  }

  const bareRe = /\$\{([A-Z][A-Z0-9_]*)\}/g;
  while ((match = bareRe.exec(content)) !== null) {
    if (assigned.has(match[1])) continue;
    add(match[1], null);
  }

  for (const key of exported) add(key, null);

  return order.map((key) => ({ key, defaultValue: defaults.get(key) ?? null }));
}

function discoverDocumentedEnv(facts: ProjectFacts): DiscoveredEnv[] {
  const out: DiscoveredEnv[] = [];
  const seen = new Set<string>();
  const push = (
    key: string,
    sourceRel: string,
    kind: 'doc' | 'script',
    defaultValue: string | null,
  ) => {
    if (!isEnvName(key) || seen.has(key)) return;
    seen.add(key);
    out.push({ key, sourceRel, kind, defaultValue });
  };

  for (const doc of facts.docs) {
    for (const found of extractEnvFromDoc(doc)) push(found.key, doc.rel, 'doc', found.defaultValue);
  }
  for (const script of facts.shellScripts) {
    for (const found of extractEnvFromScript(script.content)) {
      push(found.key, script.rel, 'script', found.defaultValue);
    }
  }
  return out;
}

function envDiscoveredDetail(env: DiscoveredEnv): string {
  const def =
    env.defaultValue && !isSensitiveEnvKey(env.key) ? ` · 默认 ${clip(env.defaultValue, 60)}` : '';
  if (env.kind === 'doc') {
    return `文档提及 · 未发现 .env 配置（仅显示键名）${def} · ${env.sourceRel}`;
  }
  return `脚本可配置变量${def} · ${env.sourceRel}`;
}

function buildEnvSection(
  input: BuildConfigBoardInput,
  facts: ProjectFacts,
  ids: IdRegistry,
): ConfigBoardSection {
  const items: ConfigBoardItem[] = [];
  const seen = new Set<string>();

  const envKeys = Array.isArray(input.envKeys) ? input.envKeys : [];
  for (const entry of envKeys) {
    if (!entry || typeof entry.key !== 'string') continue;
    const key = entry.key.trim();
    if (!key || seen.has(key)) continue;
    if (items.length >= MAX_ENV_ITEMS) break;
    seen.add(key);
    const source = typeof entry.source === 'string' && entry.source.trim() ? entry.source.trim() : '.env';
    const filled = entry.filled === true;
    items.push(
      makeItem({
        id: ids.take(`env:${key}`),
        label: key,
        value: null,
        detail: `${source} · ${filled ? '已填写' : '未填写'}`,
        tone: filled ? 'ready' : 'todo',
        code: true,
        copyable: true,
      }),
    );
  }

  if (items.length < MAX_ENV_ITEMS) {
    for (const env of discoverDocumentedEnv(facts)) {
      if (items.length >= MAX_ENV_ITEMS) break;
      if (seen.has(env.key)) continue;
      seen.add(env.key);
      items.push(
        makeItem({
          id: ids.take(`env:${env.key}`),
          label: env.key,
          value: null,
          detail: envDiscoveredDetail(env),
          tone: 'info',
          code: true,
          copyable: true,
        }),
      );
    }
  }

  return {
    id: 'env',
    title: SECTION_TITLES.env,
    description: '需要配置的环境变量（只列键名，不展示具体值）',
    items,
    emptyText: '没有发现需要配置的环境变量。',
  };
}

// ---------------------------------------------------------------------------
// 4. integrations — MCP server snippets (and pyproject -mcp fallback)
// ---------------------------------------------------------------------------

function buildIntegrationsSection(facts: ProjectFacts, ids: IdRegistry): ConfigBoardSection {
  const items: ConfigBoardItem[] = [];

  for (const snippet of facts.mcpSnippets) {
    const value = JSON.stringify({ mcpServers: { [snippet.name]: snippet.config } }, null, 2);
    items.push(
      makeItem({
        id: ids.take(`integration:mcp:${slugify(snippet.name) || 'server'}`),
        label: `MCP · ${snippet.name}`,
        value,
        detail: `来自 ${snippet.sourceRel} · 复制到 MCP 客户端即可接入`,
        tone: 'ready',
        code: true,
        copyable: true,
      }),
    );
  }

  // Fallback: a pyproject console script that ends in `-mcp` is an MCP entry point.
  if (items.length === 0) {
    for (const pyproject of facts.pyprojects) {
      for (const entry of pyproject.scripts) {
        const name = entry.name.trim();
        if (!name || !/-mcp$/i.test(name)) continue;
        const installed = findVenvBin(facts, name);
        items.push(
          makeItem({
            id: ids.take(`integration:mcp:${slugify(name) || 'server'}`),
            label: `MCP · ${name.replace(/-mcp$/i, '')}`,
            value: installed ?? name,
            detail: `MCP Server 入口 · ${pyproject.rel} [project.scripts]`,
            tone: 'ready',
            code: true,
            copyable: true,
          }),
        );
      }
    }
  }

  return {
    id: 'integrations',
    title: SECTION_TITLES.integrations,
    description: '外部服务、MCP 配置、仓库与部署入口',
    items,
    emptyText: '暂未在文档中发现 MCP 或外部服务接入配置。',
  };
}

// ---------------------------------------------------------------------------
// 5. toolchain — runtimes, local toolchains, hardware / serial devices
// ---------------------------------------------------------------------------

interface CaptureCacheEntry {
  at: number;
  value: string | null;
}

const CAPTURE_TTL_MS = 60_000;
const captureCache = new Map<string, CaptureCacheEntry>();

async function runCapture(bin: string, args: string[], timeoutMs: number): Promise<string | null> {
  try {
    const result = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
    });
    const stdout = String(result.stdout ?? '').trim();
    const stderr = String(result.stderr ?? '').trim();
    return stdout || stderr || null;
  } catch {
    return null;
  }
}

/**
 * Run a short version probe; cached for a minute and never allowed to hang.
 * A single retry absorbs transient cold-start spawn delays (we only probe
 * binaries that already exist on disk).
 */
async function captureCommand(bin: string, args: string[], timeoutMs = 1500): Promise<string | null> {
  const key = `${bin}\u0000${args.join(' ')}`;
  const cached = captureCache.get(key);
  if (cached && Date.now() - cached.at < CAPTURE_TTL_MS) return cached.value;

  let value = await runCapture(bin, args, timeoutMs);
  if (value === null) value = await runCapture(bin, args, timeoutMs);
  captureCache.set(key, { at: Date.now(), value });
  return value;
}

function findExecutable(name: string): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/** adb installed via Android Studio is often not on PATH — check the standard SDK locations. */
function findSdkAdbBinary(): string | null {
  const candidates: string[] = [
    path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
  ];
  if (process.env.ANDROID_HOME) {
    candidates.push(path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb'));
  }
  if (process.env.ANDROID_SDK_ROOT) {
    candidates.push(path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb'));
  }
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/** Look for a package-manager install command in the docs near a tool mention. */
function findInstallHint(docs: DocFile[], mention: RegExp): string | null {
  const installRe =
    /^(?:brew|apt|apt-get|dnf|yum|pacman|winget|choco|scoop|pip|pip3|npm|pnpm|yarn|npx|go)\s+(?:install|add|get)\b[^\n`]*/i;
  for (const doc of docs) {
    const lines = doc.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      mention.lastIndex = 0;
      if (!mention.test(lines[i])) continue;
      for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 4); j += 1) {
        const found = lines[j]
          .trim()
          .replace(/^[-*]\s+/, '')
          .match(installRe);
        if (found) return clip(found[0].replace(/[`]+/g, '').trim(), 100);
      }
    }
  }
  return null;
}

function listSerialDevices(): string[] {
  try {
    return fs
      .readdirSync('/dev')
      .filter((name) => /^cu\.(?:usbmodem|usbserial|usb|wchusbserial|slab)/i.test(name))
      .sort()
      .map((name) => `/dev/${name}`);
  } catch {
    return [];
  }
}

function findVenvRoot(facts: ProjectFacts): string | null {
  if (!facts.root) return null;
  const candidates = new Set<string>(['.venv', 'venv']);
  for (const pyproject of facts.pyprojects) {
    const dir = path.dirname(pyproject.rel);
    if (dir !== '.') candidates.add(path.join(dir, '.venv'));
  }
  for (const rel of candidates) {
    if (isDirectory(path.join(facts.root, rel))) return rel;
  }
  return null;
}

function cliNamesInVenv(facts: ProjectFacts, root: string, venvRel: string): string[] {
  const names: string[] = [];
  const binDir = path.join(root, venvRel, 'bin');
  for (const pyproject of facts.pyprojects) {
    for (const entry of pyproject.scripts) {
      const name = entry.name.trim();
      if (!name || names.includes(name)) continue;
      if (isFile(path.join(binDir, name))) names.push(name);
    }
  }
  return names;
}

const DOCKER_FILE_NAMES = [
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
];

async function buildToolchainSection(
  facts: ProjectFacts,
  ids: IdRegistry,
): Promise<ConfigBoardSection> {
  const items: ConfigBoardItem[] = [];
  const section = (): ConfigBoardSection => ({
    id: 'toolchain',
    title: SECTION_TITLES.toolchain,
    description: '运行时版本、包管理器与设备依赖',
    items,
    emptyText: '暂未识别到运行时、包管理器或设备依赖。',
  });

  const root = facts.root;
  if (!root || !facts.exists) return section();

  const docText = facts.docs.map((doc) => doc.content).join('\n');
  const searchText = `${docText}\n${facts.shellScripts.map((s) => s.content).join('\n')}`;
  // Tool mentions inside code examples / scripts are real usage; a passing "ADB" in a
  // feature bullet is not. adb detection uses this narrower text.
  const fenceText = facts.docs
    .flatMap((doc) => extractFences(doc.content).map((fence) => fence.content))
    .join('\n');
  const toolSearchText = `${fenceText}\n${facts.shellScripts.map((s) => s.content).join('\n')}`;

  const hasNode = facts.rootNames.includes('package.json');
  const hasPython =
    facts.pyprojects.length > 0 ||
    facts.rootNames.includes('requirements.txt') ||
    facts.rootNames.includes('setup.py') ||
    facts.rootNames.includes('Pipfile') ||
    facts.rootNames.some((name) => name.endsWith('.py'));

  const nodeReqMatch = docText.match(/Node(?:\.js)?\s*(?:>=|≥)\s*(\d+(?:\.\d+)?)/i);
  const nodeReq = nodeReqMatch ? nodeReqMatch[1] : null;

  const pyprojectWithReq = facts.pyprojects.find((p) => p.requiresPython) ?? null;
  const pySourceRel =
    pyprojectWithReq?.rel ??
    facts.pyprojects[0]?.rel ??
    (facts.rootNames.includes('requirements.txt') ? 'requirements.txt' : 'Python 项目');

  const venvRel = findVenvRoot(facts);
  const nodeBin = hasNode ? findExecutable('node') : null;
  const npmBin = hasNode ? findExecutable('npm') : null;
  const pythonBin = hasPython
    ? findExecutable('python3') ??
      (venvRel && isExecutableFile(path.join(root, venvRel, 'bin', 'python'))
        ? path.join(root, venvRel, 'bin', 'python')
        : null)
    : null;

  const gitRequired = /\bgit\s+cli\b/i.test(docText);
  const gitBin = gitRequired ? findExecutable('git') : null;

  const localArduinoRel =
    ['.tools/bin/arduino-cli', 'tools/bin/arduino-cli'].find((rel) =>
      isFile(path.join(root, rel)),
    ) ?? null;
  const arduinoOnPath = localArduinoRel ? null : findExecutable('arduino-cli');
  const arduinoMentioned = /arduino-cli/i.test(searchText) || facts.firmware.inos.length > 0;
  const showArduino = Boolean(localArduinoRel || arduinoOnPath || arduinoMentioned);
  const arduinoBin = localArduinoRel
    ? path.join(root, localArduinoRel)
    : arduinoOnPath;

  const venvVoiceRel = venvRel
    ? isFile(path.join(root, venvRel, 'bin', 'stackchan-voice'))
      ? `${venvRel}/bin/stackchan-voice`
      : null
    : null;
  const voiceMentioned = /mlx-whisper|stackchan-voice|离线语音/i.test(searchText);

  const adbMentioned = /\badb\b/i.test(toolSearchText);
  const adbOnPath = adbMentioned ? findExecutable('adb') : null;
  const adbSdkPath = adbMentioned && !adbOnPath ? findSdkAdbBinary() : null;
  const adbBin = adbOnPath ?? adbSdkPath;

  const dockerFiles = DOCKER_FILE_NAMES.filter((name) => facts.rootNames.includes(name));
  const dockerBin = dockerFiles.length > 0 ? findExecutable('docker') : null;

  const modelsRel = isDirectory(path.join(root, '.models')) ? '.models' : null;

  const serialMentioned =
    /usbmodem|cu\.usb|usbserial|wchusbserial|SLAB_USBtoUART/i.test(searchText);

  const [nodeVer, npmVer, pythonVer, gitVer, adbVer, dockerVer, arduinoVer] = await Promise.all([
    nodeBin ? captureCommand(nodeBin, ['--version']) : Promise.resolve(null),
    npmBin ? captureCommand(npmBin, ['--version']) : Promise.resolve(null),
    pythonBin ? captureCommand(pythonBin, ['--version']) : Promise.resolve(null),
    gitBin ? captureCommand(gitBin, ['--version']) : Promise.resolve(null),
    adbBin ? captureCommand(adbBin, ['version']) : Promise.resolve(null),
    dockerBin ? captureCommand(dockerBin, ['--version']) : Promise.resolve(null),
    arduinoBin ? captureCommand(arduinoBin, ['version']) : Promise.resolve(null),
  ]);

  // --- Node.js / npm (only when package.json exists) ---
  if (hasNode) {
    if (nodeBin) {
      const reqPart = nodeReq ? ` · 要求 Node.js >= ${nodeReq}（README）` : '';
      items.push(
        makeItem({
          id: ids.take('tool:node'),
          label: 'Node.js',
          value: firstLine(nodeVer),
          detail: `package.json · 已安装${reqPart} · ${nodeBin}`,
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      items.push(
        makeItem({
          id: ids.take('tool:node'),
          label: 'Node.js',
          value: null,
          detail: `package.json · 未检测到 node${nodeReq ? `（要求 Node.js >= ${nodeReq}）` : ''}`,
          tone: 'warn',
        }),
      );
    }

    if (npmBin) {
      items.push(
        makeItem({
          id: ids.take('tool:npm'),
          label: 'npm',
          value: firstLine(npmVer),
          detail: `package.json 脚本运行时 · ${npmBin}`,
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      items.push(
        makeItem({
          id: ids.take('tool:npm'),
          label: 'npm',
          value: null,
          detail: 'package.json 存在，但未检测到 npm',
          tone: 'warn',
        }),
      );
    }
  }

  // --- Python ---
  if (hasPython) {
    const req = pyprojectWithReq?.requiresPython ?? null;
    const reqPart = req ? ` · requires-python ${req}` : '';
    if (pythonBin) {
      items.push(
        makeItem({
          id: ids.take('tool:python'),
          label: 'Python',
          value: firstLine(pythonVer),
          detail: `${pySourceRel}${reqPart} · ${pythonBin}`,
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      items.push(
        makeItem({
          id: ids.take('tool:python'),
          label: 'Python',
          value: null,
          detail: `${pySourceRel}${reqPart} · 未检测到 python3`,
          tone: 'warn',
        }),
      );
    }
  }

  // --- Project venv ---
  if (venvRel) {
    const cliNames = cliNamesInVenv(facts, root, venvRel);
    const detail =
      cliNames.length > 0
        ? `Python 虚拟环境 · ${venvRel}/bin 可用 CLI：${cliNames.join('、')}`
        : `Python 虚拟环境 · ${venvRel}/bin 已就绪`;
    items.push(
      makeItem({
        id: ids.take('tool:venv'),
        label: '本地虚拟环境',
        value: venvRel,
        detail,
        tone: 'ready',
        code: true,
        copyable: true,
      }),
    );
  }

  // --- Git (only when the docs call it out as a requirement) ---
  if (gitRequired) {
    items.push(
      makeItem({
        id: ids.take('tool:git'),
        label: 'Git',
        value: firstLine(gitVer),
        detail: gitBin ? `文档环境要求 · ${gitBin}` : '文档环境要求 · 未检测到 git',
        tone: gitBin ? 'ready' : 'warn',
        code: true,
        copyable: true,
      }),
    );
  }

  // --- Arduino CLI (local .tools/bin or PATH) ---
  if (showArduino) {
    if (arduinoBin) {
      const versionMatch = arduinoVer ? arduinoVer.match(/Version:\s*([^\s]+)/i) : null;
      const version = versionMatch ? versionMatch[1] : firstLine(arduinoVer);
      const detail = localArduinoRel
        ? `本地工具 · 版本 ${version ?? '未知'} · 未加入 PATH（脚本通过 ARDUINO_CLI 引用）`
        : `已安装 · 版本 ${version ?? '未知'} · ${arduinoBin}`;
      items.push(
        makeItem({
          id: ids.take('tool:arduino-cli'),
          label: 'Arduino CLI',
          value: localArduinoRel ?? arduinoBin,
          detail,
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      items.push(
        makeItem({
          id: ids.take('tool:arduino-cli'),
          label: 'Arduino CLI',
          value: null,
          detail: '未检测到 arduino-cli · 可下载到 .tools/bin/ 或运行 brew install arduino-cli',
          tone: 'warn',
        }),
      );
    }
  }

  // --- Local voice input (robot's .venv/bin/stackchan-voice) ---
  if (venvVoiceRel) {
    items.push(
      makeItem({
        id: ids.take('tool:voice'),
        label: '离线语音输入',
        value: venvVoiceRel,
        detail: '本地语音输入（默认 SenseVoice；mlx-whisper 可选） · 详见 README',
        tone: 'ready',
        code: true,
        copyable: true,
      }),
    );
  } else if (voiceMentioned) {
    items.push(
      makeItem({
        id: ids.take('tool:voice'),
        label: '离线语音输入',
        value: null,
        detail: '文档提及 mlx-whisper / stackchan-voice，但未找到 .venv/bin/stackchan-voice',
        tone: 'warn',
      }),
    );
  }

  // --- adb (Android platform tools) ---
  if (adbMentioned) {
    if (adbBin) {
      const detail = adbOnPath
        ? `已安装 · ${firstLine(adbVer) ?? 'adb'} · ${adbOnPath}`
        : `已安装（Android SDK 路径，未加入 PATH） · ${firstLine(adbVer) ?? 'adb'} · ${adbBin}`;
      items.push(
        makeItem({
          id: ids.take('tool:adb'),
          label: 'adb',
          value: adbBin,
          detail,
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      const hint = findInstallHint(facts.docs, /\badb\b/i);
      const hintPart = hint ? ` · 安装：${hint}` : ' · 请安装 Android Platform Tools';
      items.push(
        makeItem({
          id: ids.take('tool:adb'),
          label: 'adb',
          value: null,
          detail: `未在 PATH 中找到 adb${hintPart}（见 README）`,
          tone: 'warn',
        }),
      );
    }
  }

  // --- Docker (only when a Dockerfile / compose file exists) ---
  if (dockerFiles.length > 0) {
    if (dockerBin) {
      items.push(
        makeItem({
          id: ids.take('tool:docker'),
          label: 'Docker',
          value: firstLine(dockerVer),
          detail: `${dockerFiles.join('、')} · ${dockerBin}`,
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      items.push(
        makeItem({
          id: ids.take('tool:docker'),
          label: 'Docker',
          value: null,
          detail: `发现 ${dockerFiles.join('、')}，但未检测到 docker 命令`,
          tone: 'warn',
        }),
      );
    }
  }

  // --- Local model cache ---
  if (modelsRel) {
    const entries = listDirNames(path.join(root, modelsRel)).filter((name) => !name.startsWith('.'));
    const detail =
      entries.length > 0
        ? `本地模型缓存 · 含 ${entries.slice(0, 5).join('、')}${entries.length > 5 ? ' 等' : ''}`
        : '本地模型缓存（空目录）';
    items.push(
      makeItem({
        id: ids.take('tool:models'),
        label: '本地模型缓存',
        value: modelsRel,
        detail,
        tone: 'ready',
        code: true,
        copyable: true,
      }),
    );
  }

  // --- USB serial device ---
  if (serialMentioned) {
    const devices = listSerialDevices();
    if (devices.length > 0) {
      items.push(
        makeItem({
          id: ids.take('device:serial'),
          label: 'USB 串口设备',
          value: devices.join(', '),
          detail: '当前已连接',
          tone: 'ready',
          code: true,
          copyable: true,
        }),
      );
    } else {
      items.push(
        makeItem({
          id: ids.take('device:serial'),
          label: 'USB 串口设备',
          value: null,
          detail: '未检测到 /dev/cu.usbmodem*（检查 USB 连接）',
          tone: 'warn',
        }),
      );
    }
  }

  return section();
}

// ---------------------------------------------------------------------------
// 6. files — curated key files, manifests, scripts and dirs
// ---------------------------------------------------------------------------

interface FileCandidate {
  rel: string;
  detail: string;
  priority: number;
  seq: number;
}

interface RootFileRole {
  detail: string;
  priority: number;
}

type DirExpand = 'scripts' | 'firmware' | 'tests' | 'host' | 'docs';

interface RootDirRole {
  detail: string;
  priority: number;
  expand?: DirExpand;
}

const ROOT_DIR_ROLES: Record<string, RootDirRole> = {
  '.venv': { detail: 'Python 虚拟环境（.venv/bin 含 CLI 入口）', priority: 700 },
  venv: { detail: 'Python 虚拟环境', priority: 699 },
  '.tools': { detail: '本地工具链（arduino-cli 等）', priority: 690 },
  '.models': { detail: '本地模型缓存', priority: 680 },
  '.build': { detail: '固件构建产物（Arduino 编译中间文件）', priority: 670 },
  host: { detail: 'Python 主机端（CLI / MCP Server）', priority: 660, expand: 'host' },
  firmware: { detail: 'Arduino 固件源码目录', priority: 650, expand: 'firmware' },
  scripts: { detail: '项目脚本（构建 / 烧录 / 工具）', priority: 640, expand: 'scripts' },
  tests: { detail: '测试目录', priority: 630, expand: 'tests' },
  test: { detail: '测试目录', priority: 629, expand: 'tests' },
  docs: { detail: '项目文档', priority: 620, expand: 'docs' },
  data: { detail: '本地数据（SQLite 数据库 / 封面图 / 运行数据）', priority: 610 },
  dist: { detail: '构建产物（前端静态资源 / 服务端 JS）', priority: 600 },
  build: { detail: '构建产物', priority: 599 },
  server: { detail: '后端服务源码（API / 采集 / 运行器）', priority: 590 },
  web: { detail: '前端源码（React 界面）', priority: 585 },
  src: { detail: '源码目录', priority: 580 },
  public: { detail: '静态资源目录', priority: 575 },
  assets: { detail: '静态资源目录', priority: 574 },
  config: { detail: '配置目录', priority: 570 },
  configs: { detail: '配置目录', priority: 570 },
  deploy: { detail: '部署配置目录', priority: 565 },
  infra: { detail: '基础设施配置目录', priority: 565 },
  examples: { detail: '示例目录', priority: 560 },
  benchmarks: { detail: '基准测试目录', priority: 555 },
  notebooks: { detail: 'Notebook 目录', priority: 550 },
};

const SKIP_ROOT_NAMES = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.DS_Store',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.turbo',
  '.next',
  '.nuxt',
  '.cache',
  '.idea',
  '.vscode',
  '.parcel-cache',
  'coverage',
  '.coverage',
]);

const LOCK_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
]);

function rootFileRole(name: string): RootFileRole | null {
  const lower = name.toLowerCase();
  switch (lower) {
    case 'readme.md':
    case 'readme.mdx':
    case 'readme.markdown':
    case 'readme.txt':
    case 'readme':
      return { detail: '项目说明与使用方式', priority: 1000 };
    case 'agents.md':
      return { detail: 'AI 协作约定与项目上下文', priority: 950 };
    case 'gemini.md':
      return { detail: 'AI 协作约定与项目上下文', priority: 950 };
    case 'claude.md':
      return { detail: 'AI 协作约定与项目上下文', priority: 950 };
    case 'plan.md':
      return { detail: '架构与数据模型设计文档', priority: 900 };
    case 'changelog.md':
      return { detail: '变更记录', priority: 710 };
    case 'contributing.md':
      return { detail: '贡献指南', priority: 690 };
    case 'package.json':
      return { detail: 'Node 项目清单与脚本', priority: 850 };
    case 'pyproject.toml':
      return { detail: 'Python 元数据与入口', priority: 845 };
    case 'requirements.txt':
      return { detail: 'Python 依赖清单', priority: 820 };
    case 'requirements-dev.txt':
      return { detail: 'Python 开发依赖清单', priority: 819 };
    case 'setup.py':
    case 'setup.cfg':
      return { detail: 'Python 打包配置', priority: 810 };
    case 'tsconfig.json':
      return { detail: 'TypeScript 编译配置', priority: 800 };
    case 'tsconfig.server.json':
      return { detail: '服务端 TypeScript 构建配置', priority: 799 };
    case 'vite.config.ts':
    case 'vite.config.js':
    case 'vite.config.mts':
    case 'vite.config.mjs':
      return { detail: 'Vite 构建与 /api 代理配置', priority: 798 };
    case 'vitest.config.ts':
    case 'jest.config.js':
    case 'jest.config.ts':
      return { detail: '测试配置', priority: 795 };
    case 'next.config.js':
    case 'next.config.mjs':
    case 'next.config.ts':
      return { detail: 'Next.js 配置', priority: 795 };
    case 'pytest.ini':
    case 'conftest.py':
      return { detail: '测试配置', priority: 795 };
    case '.env':
    case '.env.local':
      return { detail: '本地环境变量（仅检查键名，不读取明文）', priority: 790 };
    case '.env.example':
    case '.env.sample':
    case '.env.template':
      return { detail: '环境变量模板（仅键名）', priority: 789 };
    case 'dockerfile':
      return { detail: '容器镜像构建配置', priority: 785 };
    case 'docker-compose.yml':
    case 'docker-compose.yaml':
    case 'compose.yml':
    case 'compose.yaml':
      return { detail: '容器编排配置', priority: 785 };
    case 'makefile':
      return { detail: '常用任务入口（make）', priority: 784 };
    case 'cargo.toml':
      return { detail: 'Rust 项目清单', priority: 850 };
    case 'go.mod':
      return { detail: 'Go 模块清单', priority: 850 };
    case '.nvmrc':
    case '.node-version':
      return { detail: 'Node 版本约束', priority: 801 };
    case '.python-version':
      return { detail: 'Python 版本约束', priority: 801 };
    case '.prettierrc':
    case '.prettierrc.json':
    case '.prettierrc.js':
    case '.eslintrc':
    case '.eslintrc.json':
    case '.eslintrc.js':
    case 'eslint.config.js':
    case 'eslint.config.mjs':
    case 'eslint.config.ts':
    case '.editorconfig':
      return { detail: '代码风格 / 检查配置', priority: 780 };
    case 'manage.py':
      return { detail: 'Django 管理入口', priority: 740 };
    case 'app.py':
    case 'main.py':
    case 'cli.py':
      return { detail: 'Python 应用入口', priority: 740 };
    case 'index.ts':
    case 'index.js':
    case 'index.mjs':
    case 'server.ts':
    case 'server.js':
      return { detail: '应用入口', priority: 740 };
    case 'index.html':
      return { detail: '页面入口 HTML', priority: 735 };
    case '.gitignore':
      return { detail: 'Git 忽略规则', priority: 770 };
    default:
      break;
  }

  if (/^\.env(?:\.|$)/.test(lower)) {
    return { detail: '环境变量配置（仅检查键名）', priority: 789 };
  }
  if (name.endsWith('.md')) return { detail: '项目文档', priority: 680 };
  if (/\.(?:sh|bash)$/i.test(name)) return { detail: scriptRole(name), priority: 700 };

  const ext = path.extname(lower);
  if (['.json', '.toml', '.yaml', '.yml', '.ini', '.cfg', '.conf'].includes(ext)) {
    return { detail: '配置文件', priority: 760 };
  }
  if (
    ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.go', '.rs', '.swift', '.rb'].includes(ext)
  ) {
    return { detail: '入口 / 源码文件', priority: 730 };
  }
  if (ext === '.html') return { detail: 'HTML 入口', priority: 730 };
  return null;
}

function buildFilesSection(facts: ProjectFacts, ids: IdRegistry): ConfigBoardSection {
  const items: ConfigBoardItem[] = [];
  const section = (): ConfigBoardSection => ({
    id: 'files',
    title: SECTION_TITLES.files,
    description: '值得关注的关键配置文件、目录与入口',
    items,
    emptyText: '暂未发现需要关注的关键配置文件或目录。',
  });

  const root = facts.root;
  if (!root || !facts.exists) return section();

  const candidates: FileCandidate[] = [];
  let seq = 0;
  const push = (rel: string, detail: string, priority: number) => {
    candidates.push({ rel, detail, priority, seq });
    seq += 1;
  };

  // -- expansion helpers -----------------------------------------------------
  const expandScripts = (abs: string, relDir: string) => {
    let added = 0;
    for (const name of listDirNames(abs)) {
      if (added >= 10) break;
      if (name.startsWith('.') || name === '__pycache__') continue;
      if (!/\.(?:sh|bash|zsh|py)$/i.test(name)) continue;
      if (!isFile(path.join(abs, name))) continue;
      push(`${relDir}/${name}`, scriptRole(name), 550);
      added += 1;
    }
  };

  const expandFirmware = () => {
    for (const dir of facts.firmware.dirs) push(dir, 'Arduino 固件工程', 560);
    for (const ino of facts.firmware.inos) push(ino, 'Arduino 固件入口', 800);
    for (const header of facts.firmware.headers.slice(0, 4)) {
      const detail = /asset/i.test(header.name)
        ? '固件素材头文件（表情 / 字体资源）'
        : '固件头文件 / 源码';
      push(header.rel, detail, 530);
    }
  };

  const expandTests = (abs: string, relDir: string) => {
    let added = 0;
    for (const name of listDirNames(abs)) {
      if (added >= 8) break;
      if (name.startsWith('.') || name === '__pycache__') continue;
      if (!isFile(path.join(abs, name))) continue;
      const isTest = /(?:^test_|_test\.|\.test\.|\.spec\.)/i.test(name);
      push(`${relDir}/${name}`, isTest ? '测试文件（单元 / 集成）' : '测试资源 / 配置', 540);
      added += 1;
    }
  };

  const expandDocs = (abs: string, relDir: string) => {
    let added = 0;
    for (const name of listDirNames(abs)) {
      if (added >= 6) break;
      if (!/\.(?:md|mdx|markdown)$/i.test(name)) continue;
      if (!isFile(path.join(abs, name))) continue;
      push(`${relDir}/${name}`, '项目文档', 520);
      added += 1;
    }
  };

  const expandHost = (abs: string, relDir: string) => {
    for (const name of listDirNames(abs)) {
      if (name.startsWith('.') || name === '__pycache__' || name.endsWith('.egg-info')) continue;
      const childAbs = path.join(abs, name);
      if (isDirectory(childAbs)) {
        if (isFile(path.join(childAbs, '__init__.py'))) {
          const files = listDirNames(childAbs)
            .filter((f) => isFile(path.join(childAbs, f)) && !f.startsWith('__'))
            .slice(0, 6);
          push(
            `${relDir}/${name}`,
            files.length > 0 ? `Python 包源码 · ${files.join('、')}` : 'Python 包源码',
            600,
          );
        } else if (ROOT_DIR_ROLES[name]) {
          push(`${relDir}/${name}`, ROOT_DIR_ROLES[name].detail, ROOT_DIR_ROLES[name].priority - 5);
        }
        continue;
      }
      if (!isFile(childAbs)) continue;
      const role = rootFileRole(name);
      if (role) push(`${relDir}/${name}`, role.detail, Math.min(role.priority, 848));
    }
  };

  // -- root entries ----------------------------------------------------------
  for (const name of facts.rootNames) {
    if (!name || SKIP_ROOT_NAMES.has(name) || LOCK_FILES.has(name)) continue;
    if (name.endsWith('.egg-info')) continue;
    const abs = path.join(root, name);
    const st = safeStat(abs);
    if (!st) continue;

    if (st.isDirectory()) {
      const role = ROOT_DIR_ROLES[name];
      if (role) {
        const detail =
          name === '.build' && facts.firmware.inos.length === 0
            ? '构建产物'
            : role.detail;
        push(name, detail, role.priority);
        if (role.expand === 'scripts') expandScripts(abs, name);
        else if (role.expand === 'firmware') expandFirmware();
        else if (role.expand === 'tests') expandTests(abs, name);
        else if (role.expand === 'host') expandHost(abs, name);
        else if (role.expand === 'docs') expandDocs(abs, name);
        continue;
      }
      if (name.startsWith('.')) continue;
      if (isFile(path.join(abs, '__init__.py'))) {
        const subdirs = listDirNames(abs).filter(
          (child) =>
            isDirectory(path.join(abs, child)) &&
            !child.startsWith('.') &&
            child !== '__pycache__',
        );
        const detail =
          subdirs.length > 0
            ? `Python 包源码 · 含 ${subdirs.slice(0, 8).join(' / ')}`
            : 'Python 包源码';
        push(name, clip(detail, 110), 560);
      } else if (isFile(path.join(abs, 'package.json'))) {
        push(name, '子项目（Node 包）', 555);
      }
      continue;
    }

    if (st.isFile()) {
      const role = rootFileRole(name);
      if (role) push(name, role.detail, role.priority);
    }
  }

  // -- dedupe, order by priority, cap ---------------------------------------
  const seenRel = new Set<string>();
  const unique: FileCandidate[] = [];
  for (const candidate of candidates) {
    if (seenRel.has(candidate.rel)) continue;
    seenRel.add(candidate.rel);
    unique.push(candidate);
  }
  unique.sort((a, b) => b.priority - a.priority || a.seq - b.seq);

  for (const candidate of unique.slice(0, MAX_FILE_ITEMS)) {
    items.push(
      makeItem({
        id: ids.take(`file:${candidate.rel}`),
        label: candidate.rel,
        value: null,
        detail: candidate.detail,
        tone: 'info',
        code: true,
        copyable: true,
      }),
    );
  }

  return section();
}

// ---------------------------------------------------------------------------
// Counts + public builder
// ---------------------------------------------------------------------------

function countTones(sections: ConfigBoardSection[]): ConfigBoardCounts {
  const counts: ConfigBoardCounts = { ready: 0, todo: 0, warn: 0, info: 0 };
  for (const section of sections) {
    for (const item of section.items) {
      counts[item.tone] += 1;
    }
  }
  return counts;
}

export async function buildConfigBoard(input: BuildConfigBoardInput): Promise<ConfigBoardPayload> {
  // Never let an unreadable / moved project path throw the board.
  let facts: ProjectFacts;
  try {
    facts = loadProjectFacts(input.project);
  } catch {
    facts = loadProjectFacts({ path: '' } as ProjectDTO);
  }

  const ids = new IdRegistry();
  const sections: ConfigBoardSection[] = [
    buildStartSection(input, facts, ids),
    buildCommandsSection(input, facts, ids),
    buildEnvSection(input, facts, ids),
    buildIntegrationsSection(facts, ids),
    await buildToolchainSection(facts, ids),
    buildFilesSection(facts, ids),
  ];

  return {
    generatedAt: Date.now(),
    sections,
    counts: countTones(sections),
    manual: input.manual ?? { note: '', items: [] },
  };
}

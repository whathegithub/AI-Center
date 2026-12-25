export type ProjectStage = 'ready' | 'wip' | 'experiment' | 'shelved';
export type DrawerTab = 'overview' | 'notes' | 'activity' | 'run' | 'details';

export interface ProjectRuntime {
  running: boolean;
  pid: number | null;
  command: string | null;
  url: string | null;
  startedAt: number | null;
  exitCode: number | null;
}

export interface ProjectCommand {
  label: string;
  command: string;
}

export interface ProjectAnalysis {
  summary: string;
  purpose?: string;
  features: string[];
  runCommand: string | null;
  prerequisites?: string[];
  quickCommands?: ProjectCommand[];
  gotchas?: string[];
  nextSteps?: string[];
  source: 'llm' | 'heuristic';
  analyzedAt: number;
}

export interface EnvKeyStatus {
  key: string;
  filled: boolean;
  source: string;
}

export interface ExternalPortInfo {
  port: number;
  pid: number;
  command: string;
  url: string;
}

export interface ProjectInspect {
  envKeys: EnvKeyStatus[];
  detectedCommands: ProjectCommand[];
  externalPorts: ExternalPortInfo[];
  detectedRepoUrl: string | null;
}

export type ConfigBoardTone = 'ready' | 'todo' | 'warn' | 'info';

export interface ConfigBoardItem {
  id: string;
  label: string;
  value: string | null;
  detail: string | null;
  tone: ConfigBoardTone;
  code: boolean;
  copyable: boolean;
  href: string | null;
}

export interface ConfigBoardSection {
  id: string;
  title: string;
  description: string | null;
  items: ConfigBoardItem[];
  emptyText: string;
}

export interface ConfigBoardManualItem {
  id: string;
  label: string;
  value: string;
  note: string | null;
  done: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ConfigBoardManualItemInput {
  id: string;
  label: string;
  value: string;
  note?: string | null;
  done?: boolean;
}

export interface ConfigBoardPayload {
  generatedAt: number;
  sections: ConfigBoardSection[];
  counts: { ready: number; todo: number; warn: number; info: number };
  manual: { note: string; items: ConfigBoardManualItem[] };
}

export interface ReportedRuntime {
  running: boolean;
  url: string | null;
  command: string | null;
  reportedAt: number;
}

export interface McpInfo {
  mcpEntryPath: string;
  serverUrl: string;
  configJson: string;
  globalRuleSnippet: string;
  projectMapRuleSnippet: string;
  runtimeCurlSnippet: string;
}

export type ProjectMapModuleStatus = 'done' | 'in_progress' | 'blocked' | 'todo';

export interface ProjectMapModule {
  name: string;
  status: ProjectMapModuleStatus;
  detail: string | null;
}

export interface ProjectMap {
  exists: boolean;
  file: string | null;
  hash: string | null;
  mtimeMs: number | null;
  stage: ProjectStage | null;
  progress: number | null;
  focus: string | null;
  updatedAtText: string | null;
  overview: string | null;
  modules: ProjectMapModule[];
  nextSteps: string[];
  blockers: string[];
  decisions: string[];
  counts: {
    done: number;
    inProgress: number;
    blocked: number;
    todo: number;
    total: number;
  };
}

export interface ProjectMapPayload {
  map: ProjectMap | null;
  raw: string | null;
  template: string;
  initPrompt: string;
}

export interface Project {
  id: string;
  path: string;
  name: string;
  summary: string | null;
  summarySource: 'auto' | 'manual' | null;
  stack: string[];
  status: 'active' | 'paused' | 'archived';
  stage: ProjectStage;
  icon: string;
  accent: string;
  runCommand: string | null;
  detectedRunCommand: string | null;
  previewUrl: string | null;
  coverUrl: string | null;
  repoUrl: string | null;
  deployUrl: string | null;
  commands: ProjectCommand[];
  aiProfile: ProjectAnalysis | null;
  pathState: 'ok' | 'missing';
  pinned: boolean;
  tags: string[];
  lastSeenAt: number | null;
  lastActiveAt: number | null;
  createdAt: number;
  updatedAt: number;
  unreadCount: number;
  stalled: boolean;
  currentBranch: string | null;
  latestCommit: { hash: string; subject: string; date: number } | null;
  dirtyCount: number;
  pinnedProgress: string | null;
  pendingChecklistCount: number;
  degradedWatcher: boolean;
  runtime: ProjectRuntime;
  reportedRuntime: ReportedRuntime | null;
  projectMap: ProjectMap | null;
}

export interface LedgerEvent {
  id: number;
  projectId: string;
  type: string;
  dedupeKey: string;
  occurredAt: number;
  detectedAt: number;
  backfill: boolean;
  title: string;
  payload: Record<string, unknown> | null;
  workSessionId: number | null;
}

export interface WorkSession {
  id: number;
  projectId: string;
  startedAt: number;
  endedAt: number | null;
  commitCount: number;
  fileCount: number;
  metrics: {
    topDirs: string[];
    depAdded: number;
    depRemoved: number;
    depChanged: number;
    versionChanges: string[];
    tagsAdded: string[];
  };
  summary: string;
  edited: boolean;
  events: LedgerEvent[];
}

export interface Note {
  id: number;
  projectId: string;
  kind: 'progress' | 'decision' | 'abandon' | 'milestone';
  content: string;
  pinned: boolean;
  createdAt: number;
}

export interface Dossier {
  project: Project;
  pinnedProgress: Note | null;
  workSessions: WorkSession[];
  orphanEvents: LedgerEvent[];
  notes: Note[];
}

export interface AppSettings {
  pollIntervalSec: number;
  debounceMs: number;
  sessionGapMinutes: number;
  stalledDays: number;
  maxWatchFiles: number;
  backfillCommits: number;
  ignores: string[];
  notificationsEnabled: boolean;
  retentionDays: number;
  llmSummaryEnabled: boolean;
  llmApiUrl: string;
  llmModel: string;
  llmApiKey: string;
  hasLlmApiKey?: boolean;
  clearLlmApiKey?: boolean;
}

export interface SystemStatus {
  driver: string;
  platform?: string;
  sseClients: number;
  projects: { total: number; active: number; missing: number };
  scheduler: {
    lastPollAt: number | null;
    inFlightCount: number;
    queueLength: number;
    degradedWatchers: Record<string, string>;
    permissionWarnings: Record<string, string>;
  };
}

export interface UnseenGroup {
  project: Project;
  events: LedgerEvent[];
}

export interface LogLine {
  ts: number;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export const api = {
  listProjects: (includeArchived = false) =>
    req<{ projects: Project[] }>(`/api/projects${includeArchived ? '?includeArchived=1' : ''}`),
  importProjects: (paths: string[]) =>
    req<{ created: Project[]; skipped: Array<{ path: string; reason: string }> }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  patchProject: (id: string, body: Record<string, unknown>) =>
    req<{ project: Project }>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),
  markProjectSeen: (id: string) =>
    req<{ ok: boolean; lastSeenAt: number }>(`/api/projects/${id}/seen`, { method: 'POST' }),
  getUnseenEvents: () => req<{ groups: UnseenGroup[] }>('/api/events/unseen'),
  markAllSeen: () => req<{ ok: boolean; lastSeenAt: number }>('/api/events/seen-all', { method: 'POST' }),
  getDossier: (id: string) => req<Dossier>(`/api/projects/${id}/dossier`),
  getContext: (id: string) =>
    req<{ markdown: string; fileName: string }>(`/api/projects/${id}/context`),
  syncContext: (id: string, mode: 'file' | 'agents_section') =>
    req<{ ok: boolean; targetPath: string; fileName: string }>(`/api/projects/${id}/sync-context`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  getMcpInfo: () => req<McpInfo>('/api/mcp/info'),
  getProjectMap: (id: string) => req<ProjectMapPayload>(`/api/projects/${id}/project-map`),
  initProjectMap: (
    id: string,
    body?: { location?: 'root' | 'dot_ai'; overwrite?: boolean },
  ) =>
    req<{ ok: boolean; file: string; targetPath: string; map: ProjectMap; raw: string }>(
      `/api/projects/${id}/project-map/init`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    ),
  syncMcpProtocol: (id: string) =>
    req<{ ok: boolean; targetPath: string; fileName: string }>(
      `/api/projects/${id}/sync-mcp-protocol`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  getReadme: (id: string) =>
    req<{ readme: { file: string; content: string } | null; detectedRunCommand: string | null }>(
      `/api/projects/${id}/readme`,
    ),
  uploadCover: (id: string, dataUrl: string) =>
    req<{ coverUrl: string }>(`/api/projects/${id}/cover`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }),
  deleteCover: (id: string) =>
    req<{ ok: boolean }>(`/api/projects/${id}/cover`, { method: 'DELETE' }),
  captureCover: (id: string, url?: string) =>
    req<{ coverUrl: string }>(`/api/projects/${id}/capture`, {
      method: 'POST',
      body: JSON.stringify(url ? { url } : {}),
    }),
  analyzeProject: (id: string) =>
    req<{ analysis: ProjectAnalysis; project: Project }>(`/api/projects/${id}/analyze`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  inspectProject: (id: string) => req<ProjectInspect>(`/api/projects/${id}/inspect`),
  getConfigBoard: (id: string) => req<ConfigBoardPayload>(`/api/projects/${id}/config-board`),
  saveConfigBoard: (
    id: string,
    body: { note?: string; items?: ConfigBoardManualItemInput[] },
  ) =>
    req<ConfigBoardPayload>(`/api/projects/${id}/config-board`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  runProject: (id: string, command?: string) =>
    req<{ runtime: ProjectRuntime }>(`/api/projects/${id}/run`, {
      method: 'POST',
      body: JSON.stringify(command ? { command } : {}),
    }),
  stopProject: (id: string) =>
    req<{ runtime: ProjectRuntime }>(`/api/projects/${id}/stop`, { method: 'POST' }),
  getLogs: (id: string) => req<{ runtime: ProjectRuntime; logs: LogLine[] }>(`/api/projects/${id}/logs`),
  openProject: (id: string, target: 'finder' | 'terminal' | 'cursor' | 'vscode') =>
    req<{ ok: boolean }>(`/api/projects/${id}/open`, {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),
  patchWorkSession: (id: number, body: { summary?: string; generateLlm?: boolean }) =>
    req<{ ok: boolean; summary: string }>(`/api/work-sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addNote: (projectId: string, body: { kind: Note['kind']; content: string; pinned?: boolean }) =>
    req<{ note: Note }>(`/api/projects/${projectId}/notes`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  patchNote: (id: number, body: { content?: string; kind?: Note['kind']; pinned?: boolean }) =>
    req<{ note: Note }>(`/api/notes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteNote: (id: number) => req<{ ok: boolean }>(`/api/notes/${id}`, { method: 'DELETE' }),
  pickNativeFolders: () =>
    req<{ paths: string[]; cancelled: boolean }>('/api/fs/pick-folders', { method: 'POST' }),
  listFs: (targetPath?: string) =>
    req<{
      currentPath: string;
      parentPath: string | null;
      isProject: boolean;
      imported: boolean;
      entries: Array<{ name: string; path: string; isProject: boolean; isGit: boolean; imported: boolean }>;
    }>(`/api/fs/list${targetPath ? `?path=${encodeURIComponent(targetPath)}` : ''}`),
  listRoots: () => req<{ roots: Array<{ id: number; path: string; depth: number; created_at: number }> }>('/api/roots'),
  scanDiscovery: (body: { mode: 'container' | 'home'; path?: string; depth: number; saveRoot?: boolean }) =>
    req<{
      rootPath: string;
      truncated: boolean;
      candidates: Array<{ path: string; name: string; isGit: boolean; manifests: string[]; imported: boolean }>;
    }>('/api/discovery/scan', { method: 'POST', body: JSON.stringify(body) }),
  search: (q: string) =>
    req<{
      query: string;
      groups: Array<{
        projectId: string;
        projectName: string;
        projectPath: string;
        items: Array<{ entityType: 'project' | 'event' | 'note'; entityId: string; occurredAt: number; snippet: string }>;
      }>;
    }>(`/api/search?q=${encodeURIComponent(q)}`),
  getStatus: () => req<SystemStatus>('/api/status'),
  getSettings: () => req<{ settings: AppSettings }>('/api/settings'),
  saveSettings: (patch: Partial<AppSettings>) =>
    req<{ settings: AppSettings }>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
};

export const STAGE_META: Record<ProjectStage, { label: string; pill: string }> = {
  ready: { label: '拿来即用', pill: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/20' },
  wip: { label: '进行中', pill: 'bg-blue-500/12 text-blue-700 dark:text-blue-300 ring-1 ring-blue-500/20' },
  experiment: { label: '实验中', pill: 'bg-violet-500/12 text-violet-700 dark:text-violet-300 ring-1 ring-violet-500/20' },
  shelved: { label: '已搁置', pill: 'bg-zinc-500/12 text-zinc-600 dark:text-zinc-400 ring-1 ring-zinc-500/20' },
};

export function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-1000px';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export const ACCENT_STYLES: Record<string, { banner: string; iconBg: string; dot: string }> = {
  indigo: {
    banner: 'from-indigo-500/15 via-blue-500/8 to-transparent',
    iconBg: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300',
    dot: 'bg-indigo-500',
  },
  emerald: {
    banner: 'from-emerald-500/15 via-teal-500/8 to-transparent',
    iconBg: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  amber: {
    banner: 'from-amber-500/18 via-orange-500/8 to-transparent',
    iconBg: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  rose: {
    banner: 'from-rose-500/15 via-pink-500/8 to-transparent',
    iconBg: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
    dot: 'bg-rose-500',
  },
  sky: {
    banner: 'from-sky-500/15 via-cyan-500/8 to-transparent',
    iconBg: 'bg-sky-500/15 text-sky-600 dark:text-sky-300',
    dot: 'bg-sky-500',
  },
  violet: {
    banner: 'from-violet-500/15 via-purple-500/8 to-transparent',
    iconBg: 'bg-violet-500/15 text-violet-600 dark:text-violet-300',
    dot: 'bg-violet-500',
  },
};

export const ICON_CHOICES = ['🚀', '⚡', '🧩', '🛠️', '✨', '📦', '🎯', '🔮', '🤖', '🎨', '📊', '🌐', '🧠', '📱'];

export function formatRelativeTime(ts: number | null): string {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days < 30) return `${days} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const EVENT_TYPE_LABEL: Record<string, string> = {
  commit: '提交',
  head_reset: '重置',
  branch_switch: '分支',
  worktree_change: '工作区',
  file_change: '文件',
  version_change: '版本',
  tag_added: '标签',
  changelog_updated: '日志',
  project_map_updated: '项目地图',
  dep_added: '加依赖',
  dep_removed: '删依赖',
  dep_changed: '升依赖',
  lockfile_changed: '锁文件',
  path_missing: '失联',
  path_restored: '恢复',
};

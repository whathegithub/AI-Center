export type ProjectStatus = 'active' | 'paused' | 'archived';
export type ProjectStage = 'ready' | 'wip' | 'experiment' | 'shelved';
export type PathState = 'ok' | 'missing';
export type SummarySource = 'auto' | 'manual';
export type CollectorName = 'git' | 'manifest' | 'changelog' | 'filetree' | 'project_map';
export type NoteKind = 'progress' | 'decision' | 'abandon' | 'milestone';

export type EventType =
  | 'commit'
  | 'head_reset'
  | 'branch_switch'
  | 'worktree_change'
  | 'file_change'
  | 'version_change'
  | 'tag_added'
  | 'changelog_updated'
  | 'project_map_updated'
  | 'dep_added'
  | 'dep_removed'
  | 'dep_changed'
  | 'lockfile_changed'
  | 'path_missing'
  | 'path_restored';

export interface ProjectRow {
  id: string;
  path: string;
  path_key: string;
  name: string;
  summary: string | null;
  summary_source: SummarySource | null;
  stack: string | null;
  status: ProjectStatus;
  stage: ProjectStage;
  icon: string | null;
  accent: string | null;
  run_command: string | null;
  preview_url: string | null;
  cover_updated_at: number | null;
  repo_url: string | null;
  deploy_url: string | null;
  commands: string | null;
  ai_profile: string | null;
  config_board: string | null;
  path_state: PathState;
  pinned: number;
  tags: string | null;
  last_seen_at: number | null;
  last_active_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface ProjectRuntimeDTO {
  running: boolean;
  pid: number | null;
  command: string | null;
  url: string | null;
  startedAt: number | null;
  exitCode: number | null;
}

export interface ProjectCommandDTO {
  label: string;
  command: string;
}

export interface ProjectAIProfileDTO {
  summary: string;
  purpose?: string;
  features: string[];
  runCommand: string | null;
  prerequisites?: string[];
  quickCommands?: ProjectCommandDTO[];
  gotchas?: string[];
  nextSteps?: string[];
  source: 'llm' | 'heuristic';
  analyzedAt: number;
}

export interface ReportedRuntimeDTO {
  running: boolean;
  url: string | null;
  command: string | null;
  reportedAt: number;
}

export interface ProjectDTO {
  id: string;
  path: string;
  name: string;
  summary: string | null;
  summarySource: SummarySource | null;
  stack: string[];
  status: ProjectStatus;
  stage: ProjectStage;
  icon: string;
  accent: string;
  runCommand: string | null;
  detectedRunCommand: string | null;
  previewUrl: string | null;
  coverUrl: string | null;
  repoUrl: string | null;
  deployUrl: string | null;
  commands: ProjectCommandDTO[];
  aiProfile: ProjectAIProfileDTO | null;
  pathState: PathState;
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
  runtime: ProjectRuntimeDTO;
  reportedRuntime: ReportedRuntimeDTO | null;
  projectMap: ProjectMapSnapshot | null;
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

export interface ConfigBoardStore {
  note: string;
  items: ConfigBoardManualItem[];
}

export interface ConfigBoardCounts {
  ready: number;
  todo: number;
  warn: number;
  info: number;
}

export interface ConfigBoardPayload {
  generatedAt: number;
  sections: ConfigBoardSection[];
  counts: ConfigBoardCounts;
  manual: ConfigBoardStore;
}

export interface EventRow {
  id: number;
  project_id: string;
  type: EventType;
  dedupe_key: string;
  occurred_at: number;
  detected_at: number;
  backfill: number;
  title: string;
  payload: string | null;
  work_session_id: number | null;
}

export interface EventDTO {
  id: number;
  projectId: string;
  type: EventType;
  dedupeKey: string;
  occurredAt: number;
  detectedAt: number;
  backfill: boolean;
  title: string;
  payload: Record<string, unknown> | null;
  workSessionId: number | null;
}

export interface WorkSessionMetrics {
  topDirs: string[];
  depAdded: number;
  depRemoved: number;
  depChanged: number;
  versionChanges: string[];
  tagsAdded: string[];
}

export interface WorkSessionRow {
  id: number;
  project_id: string;
  started_at: number;
  ended_at: number | null;
  commit_count: number;
  file_count: number;
  metrics: string | null;
  summary: string | null;
  edited: number;
}

export interface WorkSessionDTO {
  id: number;
  projectId: string;
  startedAt: number;
  endedAt: number | null;
  commitCount: number;
  fileCount: number;
  metrics: WorkSessionMetrics;
  summary: string;
  edited: boolean;
  events: EventDTO[];
}

export interface NoteRow {
  id: number;
  project_id: string;
  kind: NoteKind;
  content: string;
  pinned: number;
  created_at: number;
}

export interface NoteDTO {
  id: number;
  projectId: string;
  kind: NoteKind;
  content: string;
  pinned: boolean;
  createdAt: number;
}

export interface RootRow {
  id: number;
  path: string;
  depth: number;
  created_at: number;
}

export interface GitCommitInfo {
  hash: string;
  author: string;
  date: number;
  subject: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
  files: string[];
}

export interface GitSnapshot {
  isRepo: boolean;
  gitDir: string | null;
  gitCommonDir: string | null;
  branch: string | null;
  detached: boolean;
  unborn: boolean;
  head: string | null;
  branchTips: Record<string, string>;
  worktree: {
    added: string[];
    modified: string[];
    deleted: string[];
    total: number;
    hash: string;
  };
  tags: Record<string, string>;
  recentCommits?: GitCommitInfo[];
  overflowCommits?: number;
}

export interface ManifestFileSnapshot {
  file: string;
  kind: string;
  version: string | null;
  description: string | null;
  deps: Record<string, { version: string; scope: string }>;
}

export interface ManifestSnapshot {
  files: Record<string, ManifestFileSnapshot>;
  locks: Record<string, string>;
}

export interface ChangelogSnapshot {
  files: Record<string, string>;
}

export interface FileTreeEntry {
  size: number;
  mtimeMs: number;
  hash?: string;
}

export interface FileTreeSnapshot {
  truncated: boolean;
  totalFiles: number;
  entries: Record<string, FileTreeEntry>;
}

export type ProjectMapModuleStatus = 'done' | 'in_progress' | 'blocked' | 'todo';

export interface ProjectMapModule {
  name: string;
  status: ProjectMapModuleStatus;
  detail: string | null;
}

export interface ProjectMapSnapshot {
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

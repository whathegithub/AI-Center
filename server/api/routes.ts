import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isSafeHttpUrl, normalizeProjectPath, PORT, PROJECT_ROOT } from '../config.js';
import { loadSettings, saveSettings, type SqliteAdapter } from '../db/index.js';
import {
  deleteProjectSearchEntries,
  deleteSearchEntry,
  upsertSearchEntry,
} from '../db/schema.js';
import { analyzeProject } from '../analyzer/index.js';
import {
  collectProjectMapSnapshot,
  findAndReadProjectMap,
  renderProjectMapMarkdown,
} from '../collectors/projectMap.js';
import type { CollectionScheduler } from '../collectors/scheduler.js';
import {
  buildConfigBoard,
  parseConfigBoardStore,
  serializeConfigBoardStore,
} from '../configBoard.js';
import {
  buildGlobalRuleSnippet,
  buildMcpConfigJson,
  buildProjectContextMarkdown,
  buildProjectMapInitPrompt,
  buildProjectMapRuleSnippet,
  buildProjectMapStarter,
  containsLikelySecret,
  PROJECT_MAP_FILE_NAME,
  syncContextToProject,
  syncMcpProtocolToProject,
} from '../context.js';
import { isPathAllowedForBrowse, listSubdirectories, scanForProjects } from '../discovery/index.js';
import { generateLlmSessionSummary } from '../dossier/sessions.js';
import {
  detectRunCommand,
  openProjectIn,
  pickNativeFolders,
  readProjectReadme,
  type ProcessRunner,
} from '../runner/index.js';
import {
  captureUrlScreenshot,
  deleteCoverFile,
  detectExternalPorts,
  detectGitRemoteUrl,
  detectProjectCommands,
  inspectEnvFiles,
  readCoverFile,
  saveCoverBase64,
} from '../runner/inspect.js';
import type { SseHub } from '../sse.js';
import type {
  EventDTO,
  EventRow,
  GitSnapshot,
  NoteDTO,
  NoteRow,
  ProjectAIProfileDTO,
  ProjectCommandDTO,
  ProjectDTO,
  ProjectMapSnapshot,
  ProjectRow,
  RootRow,
  WorkSessionDTO,
  WorkSessionMetrics,
  WorkSessionRow,
} from '../types.js';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapEvent(row: EventRow): EventDTO {
  return {
    id: row.id,
    projectId: row.project_id,
    type: row.type,
    dedupeKey: row.dedupe_key,
    occurredAt: row.occurred_at,
    detectedAt: row.detected_at,
    backfill: row.backfill === 1,
    title: row.title,
    payload: parseJson<Record<string, unknown> | null>(row.payload, null),
    workSessionId: row.work_session_id,
  };
}

function mapNote(row: NoteRow): NoteDTO {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    content: row.content,
    pinned: row.pinned === 1,
    createdAt: row.created_at,
  };
}

const DEFAULT_ACCENTS = ['indigo', 'emerald', 'amber', 'rose', 'sky', 'violet'];
const DEFAULT_ICONS = ['🚀', '⚡', '🧩', '🛠️', '✨', '📦', '🎯', '🔮'];

function defaultVisualForName(name: string): { icon: string; accent: string } {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return {
    icon: DEFAULT_ICONS[hash % DEFAULT_ICONS.length],
    accent: DEFAULT_ACCENTS[hash % DEFAULT_ACCENTS.length],
  };
}

function buildProjectDTO(
  db: SqliteAdapter,
  scheduler: CollectionScheduler,
  runner: ProcessRunner,
  row: ProjectRow,
  stalledDays: number,
  now = Date.now(),
): ProjectDTO {
  const unreadRow = db.get<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM events
     WHERE project_id = ? AND backfill = 0 AND detected_at > COALESCE(?, 0)`,
    row.id,
    row.last_seen_at,
  );
  const gitSnapRow = db.get<{ payload: string }>(
    "SELECT payload FROM snapshots WHERE project_id = ? AND collector = 'git'",
    row.id,
  );
  const gitSnap = parseJson<GitSnapshot | null>(gitSnapRow?.payload, null);
  const projectMapSnapRow = db.get<{ payload: string }>(
    "SELECT payload FROM snapshots WHERE project_id = ? AND collector = 'project_map'",
    row.id,
  );
  const parsedProjectMap = parseJson<ProjectMapSnapshot | null>(projectMapSnapRow?.payload, null);
  const projectMap = parsedProjectMap?.exists ? parsedProjectMap : null;
  const latestCommitRow = db.get<EventRow>(
    "SELECT * FROM events WHERE project_id = ? AND type = 'commit' ORDER BY occurred_at DESC LIMIT 1",
    row.id,
  );
  const pinnedProgressRow = db.get<{ content: string }>(
    "SELECT content FROM notes WHERE project_id = ? AND kind = 'progress' AND pinned = 1 LIMIT 1",
    row.id,
  );
  const manualStore = parseConfigBoardStore(row.config_board);
  const pendingChecklistCount = manualStore.items.filter((item) => !item.done).length;
  let latestCommit: ProjectDTO['latestCommit'] = null;
  if (latestCommitRow) {
    const p = parseJson<Record<string, unknown>>(latestCommitRow.payload, {});
    if (typeof p.hash === 'string') {
      latestCommit = {
        hash: p.hash,
        subject: typeof p.subject === 'string' ? p.subject : latestCommitRow.title,
        date: latestCommitRow.occurred_at,
      };
    }
  }

  const stalledThreshold = now - stalledDays * 86_400_000;
  const stalled =
    row.status === 'active' &&
    row.last_active_at !== null &&
    row.last_active_at < stalledThreshold;

  const fallbackVisual = defaultVisualForName(row.name);
  const detectedRunCommand = row.path_state === 'ok' ? detectRunCommand(row.path) : null;

  return {
    id: row.id,
    path: row.path,
    name: row.name,
    summary: row.summary,
    summarySource: row.summary_source,
    stack: parseJson<string[]>(row.stack, []),
    status: row.status,
    stage: row.stage ?? 'wip',
    icon: row.icon || fallbackVisual.icon,
    accent: row.accent || fallbackVisual.accent,
    runCommand: row.run_command,
    detectedRunCommand,
    previewUrl: row.preview_url,
    coverUrl: row.cover_updated_at ? `/api/projects/${row.id}/cover?v=${row.cover_updated_at}` : null,
    repoUrl: row.repo_url ?? null,
    deployUrl: row.deploy_url ?? null,
    commands: parseJson<ProjectCommandDTO[]>(row.commands, []),
    aiProfile: parseJson<ProjectAIProfileDTO | null>(row.ai_profile, null),
    pathState: row.path_state,
    pinned: row.pinned === 1,
    tags: parseJson<string[]>(row.tags, []),
    lastSeenAt: row.last_seen_at,
    lastActiveAt: row.last_active_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    unreadCount: unreadRow?.cnt ?? 0,
    stalled,
    currentBranch: gitSnap?.isRepo ? gitSnap.branch : null,
    latestCommit,
    dirtyCount: gitSnap?.isRepo ? gitSnap.worktree.total : 0,
    pinnedProgress: pinnedProgressRow?.content?.trim() || null,
    pendingChecklistCount,
    degradedWatcher: scheduler.isWatcherDegraded(row.id),
    runtime: runner.getState(row.id),
    reportedRuntime: runner.getExternalRuntime(row.id),
    projectMap,
  };
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*^():]/g, ''))
    .filter(Boolean);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

export function registerApiRoutes(
  app: FastifyInstance,
  db: SqliteAdapter,
  scheduler: CollectionScheduler,
  sse: SseHub,
  runner: ProcessRunner,
): void {
  // SSE stream
  app.get('/api/stream', (_req, reply) => {
    sse.addClient(reply);
  });

  // Projects list
  app.get('/api/projects', (req) => {
    const query = req.query as { includeArchived?: string };
    const settings = loadSettings(db);
    const rows =
      query.includeArchived === '1'
        ? db.all<ProjectRow>('SELECT * FROM projects')
        : db.all<ProjectRow>("SELECT * FROM projects WHERE status != 'archived'");
    const now = Date.now();
    const list = rows.map((r) => buildProjectDTO(db, scheduler, runner, r, settings.stalledDays, now));
    list.sort((a, b) => {
      if (a.runtime.running !== b.runtime.running) return a.runtime.running ? -1 : 1;
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.stalled !== b.stalled) return a.stalled ? 1 : -1;
      return (b.lastActiveAt ?? b.createdAt) - (a.lastActiveAt ?? a.createdAt);
    });
    return { projects: list };
  });

  // Import project(s)
  const importSchema = z.object({
    path: z.string().min(1).optional(),
    paths: z.array(z.string().min(1)).optional(),
  });

  app.post('/api/projects', async (req, reply) => {
    const parsed = importSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '无效的路径参数' });
    }
    const rawPaths = [
      ...(parsed.data.path ? [parsed.data.path] : []),
      ...(parsed.data.paths ?? []),
    ];
    if (rawPaths.length === 0) {
      return reply.code(400).send({ error: '请提供至少一个目录路径' });
    }

    const now = Date.now();
    const settings = loadSettings(db);
    const created: ProjectDTO[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];

    for (const raw of rawPaths) {
      const norm = normalizeProjectPath(raw);
      if (!norm.exists) {
        const reason =
          norm.errorCode === 'EACCES' || norm.errorCode === 'EPERM'
            ? '无权访问该目录（请检查终端磁盘访问权限）'
            : '路径不存在';
        skipped.push({ path: raw, reason });
        continue;
      }
      try {
        if (!fs.statSync(norm.path).isDirectory()) {
          skipped.push({ path: raw, reason: '不是目录' });
          continue;
        }
      } catch {
        skipped.push({ path: raw, reason: '无权访问目录' });
        continue;
      }

      const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE path_key = ?', norm.pathKey);
      if (existing) {
        skipped.push({ path: norm.path, reason: '项目已存在' });
        continue;
      }

      const id = crypto.randomUUID();
      const name = path.basename(norm.path) || norm.path;
      const detectedRepoUrl = await detectGitRemoteUrl(norm.path).catch(() => null);
      db.run(
        `INSERT INTO projects
          (id, path, path_key, name, status, repo_url, path_state, pinned, tags, last_seen_at, last_active_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, 'ok', 0, '[]', ?, ?, ?, ?)`,
        id,
        norm.path,
        norm.pathKey,
        name,
        detectedRepoUrl,
        now,
        now,
        now,
        now,
      );
      upsertSearchEntry(db, 'project', id, id, now, name);
      const row = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id)!;
      created.push(buildProjectDTO(db, scheduler, runner, row, settings.stalledDays, now));
      scheduler.enqueue(id, true);
    }

    if (created.length > 0) {
      sse.broadcast('projects_changed', { added: created.map((p) => p.id) });
    }

    return reply.code(created.length > 0 ? 201 : 200).send({ created, skipped });
  });

  // Update project
  const safeOptionalUrlSchema = z
    .string()
    .max(500)
    .refine((val) => val.trim() === '' || isSafeHttpUrl(val), {
      message: '仅支持 http:// 或 https:// 链接',
    })
    .nullable()
    .optional();

  const patchProjectSchema = z.object({
    name: z.string().min(1).max(120).optional(),
    summary: z.string().max(500).nullable().optional(),
    status: z.enum(['active', 'paused', 'archived']).optional(),
    stage: z.enum(['ready', 'wip', 'experiment', 'shelved']).optional(),
    icon: z.string().max(16).nullable().optional(),
    accent: z.string().max(24).nullable().optional(),
    runCommand: z.string().max(300).nullable().optional(),
    previewUrl: safeOptionalUrlSchema,
    repoUrl: safeOptionalUrlSchema,
    deployUrl: safeOptionalUrlSchema,
    commands: z
      .array(
        z.object({
          label: z.string().min(1).max(60),
          command: z.string().min(1).max(300),
        }),
      )
      .max(20)
      .optional(),
    pinned: z.boolean().optional(),
    tags: z.array(z.string().min(1).max(40)).max(20).optional(),
    path: z.string().min(1).optional(),
  });

  app.patch('/api/projects/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const parsed = patchProjectSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });

    const now = Date.now();
    const data = parsed.data;
    let nextPath = existing.path;
    let nextPathKey = existing.path_key;
    let nextPathState = existing.path_state;
    let pathChanged = false;

    if (data.path && data.path !== existing.path) {
      const norm = normalizeProjectPath(data.path);
      if (!norm.exists || !fs.statSync(norm.path).isDirectory()) {
        return reply.code(400).send({ error: '新路径不存在或不是目录' });
      }
      const conflict = db.get<ProjectRow>(
        'SELECT * FROM projects WHERE path_key = ? AND id != ?',
        norm.pathKey,
        id,
      );
      if (conflict) {
        return reply.code(409).send({ error: '该路径已被其他项目占用' });
      }
      nextPath = norm.path;
      nextPathKey = norm.pathKey;
      nextPathState = 'ok';
      pathChanged = true;
    }

    const nextName = data.name ?? existing.name;
    const nextSummary = data.summary !== undefined ? data.summary : existing.summary;
    const nextSummarySource = data.summary !== undefined ? 'manual' : existing.summary_source;
    const nextStatus = data.status ?? existing.status;
    const nextStage = data.stage ?? existing.stage ?? 'wip';
    const nextIcon = data.icon !== undefined ? data.icon : existing.icon;
    const nextAccent = data.accent !== undefined ? data.accent : existing.accent;
    const nextRunCommand = data.runCommand !== undefined ? data.runCommand : existing.run_command;
    const nextPreviewUrl = data.previewUrl !== undefined ? data.previewUrl : existing.preview_url;
    const nextRepoUrl =
      data.repoUrl !== undefined ? (data.repoUrl?.trim() || null) : existing.repo_url;
    const nextDeployUrl =
      data.deployUrl !== undefined ? (data.deployUrl?.trim() || null) : existing.deploy_url;
    const nextCommands =
      data.commands !== undefined ? JSON.stringify(data.commands) : existing.commands;
    const nextPinned = data.pinned !== undefined ? (data.pinned ? 1 : 0) : existing.pinned;
    const nextTags = data.tags !== undefined ? JSON.stringify(data.tags) : existing.tags;

    db.run(
      `UPDATE projects
       SET path = ?, path_key = ?, path_state = ?, name = ?, summary = ?, summary_source = ?,
           status = ?, stage = ?, icon = ?, accent = ?, run_command = ?, preview_url = ?,
           repo_url = ?, deploy_url = ?, commands = ?, pinned = ?, tags = ?, updated_at = ?
       WHERE id = ?`,
      nextPath,
      nextPathKey,
      nextPathState,
      nextName,
      nextSummary,
      nextSummarySource,
      nextStatus,
      nextStage,
      nextIcon,
      nextAccent,
      nextRunCommand,
      nextPreviewUrl,
      nextRepoUrl,
      nextDeployUrl,
      nextCommands,
      nextPinned,
      nextTags,
      now,
      id,
    );

    const updated = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id)!;
    const stack = parseJson<string[]>(updated.stack, []);
    upsertSearchEntry(
      db,
      'project',
      id,
      id,
      updated.last_active_at ?? now,
      `${updated.name} ${updated.summary ?? ''} ${stack.join(' ')}`,
    );

    if (nextStatus !== 'active') {
      scheduler.unwatchProject(id);
    } else if (pathChanged || existing.status !== 'active') {
      scheduler.enqueue(id, false);
    }

    sse.broadcast('project_updated', { projectId: id });
    const settings = loadSettings(db);
    return { project: buildProjectDTO(db, scheduler, runner, updated, settings.stalledDays, now) };
  });

  // Delete project
  app.delete('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    await runner.stop(id);
    scheduler.unwatchProject(id);
    deleteCoverFile(id);
    db.transaction(() => {
      deleteProjectSearchEntries(db, id);
      db.run('DELETE FROM projects WHERE id = ?', id);
    });
    sse.broadcast('projects_changed', { removed: id });
    return { ok: true };
  });

  // Cover image endpoints
  app.get('/api/projects/:id/cover', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT id FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const file = readCoverFile(id);
    if (!file) return reply.code(404).send({ error: '未设置封面' });
    return reply
      .header('Content-Type', file.mime)
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .send(file.buffer);
  });

  const coverUploadSchema = z.object({
    dataUrl: z.string().min(1),
  });

  app.post('/api/projects/:id/cover', { bodyLimit: 10 * 1024 * 1024 }, (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT id FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const parsed = coverUploadSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '无效的封面图片数据' });

    try {
      saveCoverBase64(id, parsed.data.dataUrl);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    const now = Date.now();
    db.run('UPDATE projects SET cover_updated_at = ?, updated_at = ? WHERE id = ?', now, now, id);
    sse.broadcast('project_updated', { projectId: id });
    return { coverUrl: `/api/projects/${id}/cover?v=${now}` };
  });

  app.delete('/api/projects/:id/cover', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT id FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    deleteCoverFile(id);
    const now = Date.now();
    db.run('UPDATE projects SET cover_updated_at = NULL, updated_at = ? WHERE id = ?', now, id);
    sse.broadcast('project_updated', { projectId: id });
    return { ok: true };
  });

  const captureSchema = z
    .object({
      url: z.string().min(1).max(500).optional(),
    })
    .optional();

  app.post('/api/projects/:id/capture', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const parsed = captureSchema.safeParse(req.body);
    const requestedUrl = parsed.success ? parsed.data?.url?.trim() : undefined;
    const targetUrl = requestedUrl || runner.getState(id).url || existing.preview_url;
    if (!targetUrl) {
      return reply.code(400).send({ error: '没有可截取的本地预览地址，请先启动项目或填写预览 URL' });
    }

    const res = await captureUrlScreenshot(id, targetUrl);
    if (!res.ok) {
      return reply.code(400).send({ error: res.error ?? '网页截图失败' });
    }

    const now = Date.now();
    db.run('UPDATE projects SET cover_updated_at = ?, updated_at = ? WHERE id = ?', now, now, id);
    sse.broadcast('project_updated', { projectId: id });
    return { coverUrl: `/api/projects/${id}/cover?v=${now}` };
  });

  // AI / heuristic project analyzer
  app.post('/api/projects/:id/analyze', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const settings = loadSettings(db);
    const analysis = await analyzeProject(existing.path, settings);
    const now = Date.now();

    const shouldFillSummary =
      Boolean(analysis.summary) && (!existing.summary || existing.summary_source === 'auto');
    const nextSummary = shouldFillSummary ? analysis.summary : existing.summary;
    const nextSummarySource = shouldFillSummary ? 'auto' : existing.summary_source;

    // SECURITY: Never silently overwrite run_command from LLM output (prompt injection -> RCE).
    // Keep analysis.runCommand inside ai_profile so the user can review and explicitly apply it.
    db.run(
      `UPDATE projects
       SET ai_profile = ?, summary = ?, summary_source = ?, updated_at = ?
       WHERE id = ?`,
      JSON.stringify(analysis),
      nextSummary,
      nextSummarySource,
      now,
      id,
    );

    const updated = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id)!;
    const stack = parseJson<string[]>(updated.stack, []);
    upsertSearchEntry(
      db,
      'project',
      id,
      id,
      updated.last_active_at ?? now,
      `${updated.name} ${updated.summary ?? ''} ${stack.join(' ')} ${analysis.features.join(' ')}`,
    );

    sse.broadcast('project_updated', { projectId: id });
    return {
      analysis,
      project: buildProjectDTO(db, scheduler, runner, updated, settings.stalledDays, now),
    };
  });

  // Project environment / commands / ports / git remote inspection
  app.get('/api/projects/:id/inspect', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const envKeys = inspectEnvFiles(existing.path);
    const detectedCommands = detectProjectCommands(existing.path);
    const [externalPorts, detectedRepoUrl] = await Promise.all([
      detectExternalPorts(existing.path),
      detectGitRemoteUrl(existing.path),
    ]);

    return {
      envKeys,
      detectedCommands,
      externalPorts,
      detectedRepoUrl,
    };
  });

  // Per-project configuration board: auto-discovered setup + user checklist.
  app.get('/api/projects/:id/config-board', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const settings = loadSettings(db);
    const project = buildProjectDTO(db, scheduler, runner, existing, settings.stalledDays);
    const manual = parseConfigBoardStore(existing.config_board);
    const externalPorts = await detectExternalPorts(existing.path);
    return buildConfigBoard({
      project,
      envKeys: inspectEnvFiles(existing.path),
      detectedCommands: detectProjectCommands(existing.path),
      manual,
      externalPorts,
    });
  });

  const configBoardItemSchema = z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    label: z.string().trim().min(1).max(120),
    value: z.string().max(2000).default(''),
    note: z.string().max(1000).nullable().optional(),
    done: z.boolean().optional(),
  });
  const configBoardPatchSchema = z.object({
    note: z.string().max(4000).optional(),
    items: z.array(configBoardItemSchema).max(60).optional(),
  });

  app.put('/api/projects/:id/config-board', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const parsed = configBoardPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });

    const settings = loadSettings(db);
    const prev = parseConfigBoardStore(existing.config_board);
    const now = Date.now();
    const nextItems =
      parsed.data.items !== undefined
        ? parsed.data.items.map((item) => {
            const old = prev.items.find((x) => x.id === item.id);
            return {
              id: item.id,
              label: item.label.trim(),
              value: item.value.trim(),
              note: item.note?.trim() || null,
              done: item.done ?? old?.done ?? false,
              createdAt: old?.createdAt ?? now,
              updatedAt: now,
            };
          })
        : prev.items;
    const nextNote = parsed.data.note !== undefined ? parsed.data.note : prev.note;
    const nextStore = { note: nextNote, items: nextItems };

    db.run(
      'UPDATE projects SET config_board = ?, updated_at = ? WHERE id = ?',
      serializeConfigBoardStore(nextStore),
      now,
      id,
    );
    sse.broadcast('project_updated', { projectId: id });

    const updated = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id)!;
    const project = buildProjectDTO(db, scheduler, runner, updated, settings.stalledDays, now);
    const externalPorts = await detectExternalPorts(updated.path);
    return buildConfigBoard({
      project,
      envKeys: inspectEnvFiles(updated.path),
      detectedCommands: detectProjectCommands(updated.path),
      manual: nextStore,
      externalPorts,
    });
  });

  // Portable AI Context Brief (read-only generation + explicit user-triggered export)
  const buildProjectContextPayload = async (row: ProjectRow) => {
    const settings = loadSettings(db);
    const project = buildProjectDTO(db, scheduler, runner, row, settings.stalledDays);
    const manual = parseConfigBoardStore(row.config_board);
    const externalPorts = await detectExternalPorts(row.path);
    const board = await buildConfigBoard({
      project,
      envKeys: inspectEnvFiles(row.path),
      detectedCommands: detectProjectCommands(row.path),
      manual,
      externalPorts,
    });
    const noteRows = db.all<NoteRow>(
      'SELECT * FROM notes WHERE project_id = ? ORDER BY pinned DESC, created_at DESC LIMIT 30',
      row.id,
    );
    const notes = noteRows.map(mapNote);
    const pinnedProgress = notes.find((n) => n.kind === 'progress' && n.pinned) ?? null;
    const eventRows = db.all<EventRow>(
      'SELECT * FROM events WHERE project_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 10',
      row.id,
    );
    const markdown = buildProjectContextMarkdown({
      project,
      pinnedProgress,
      notes,
      recentEvents: eventRows.map(mapEvent),
      board,
    });
    return { markdown, fileName: `${project.name.replace(/[^\w.-]+/g, '-') || 'project'}-context.md` };
  };

  app.get('/api/projects/:id/context', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    return buildProjectContextPayload(existing);
  });

  const syncContextSchema = z.object({
    mode: z.enum(['file', 'agents_section']).default('file'),
  });

  app.post('/api/projects/:id/sync-context', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const parsed = syncContextSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: '同步参数无效' });

    try {
      const { markdown } = await buildProjectContextPayload(existing);
      const result = syncContextToProject(existing.path, markdown, parsed.data.mode);
      return { ok: true, ...result };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/sync-mcp-protocol', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    try {
      const result = syncMcpProtocolToProject(existing.path);
      return { ok: true, ...result };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // Per-project Project Map (read live from the monitored project's own directory)
  app.get('/api/projects/:id/project-map', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const settings = loadSettings(db);
    const project = buildProjectDTO(db, scheduler, runner, existing, settings.stalledDays);
    const rawFile = existing.path_state === 'ok' ? findAndReadProjectMap(existing.path) : null;
    const map =
      existing.path_state === 'ok'
        ? collectProjectMapSnapshot(existing.path)
        : project.projectMap;

    return {
      map,
      raw: rawFile?.content ?? null,
      template: buildProjectMapStarter(project),
      initPrompt: buildProjectMapInitPrompt(project),
    };
  });

  const initProjectMapSchema = z.object({
    location: z.enum(['root', 'dot_ai']).default('root'),
    overwrite: z.boolean().default(false),
  });

  app.post('/api/projects/:id/project-map/init', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const parsed = initProjectMapSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });

    if (!fs.existsSync(existing.path) || !fs.statSync(existing.path).isDirectory()) {
      return reply.code(400).send({ error: '项目目录不存在，无法初始化项目地图' });
    }

    const currentRaw = findAndReadProjectMap(existing.path);
    if (currentRaw && !parsed.data.overwrite) {
      return reply.code(409).send({
        error: `该项目已存在 ${currentRaw.file}，未覆盖。`,
        file: currentRaw.file,
      });
    }

    const settings = loadSettings(db);
    const project = buildProjectDTO(db, scheduler, runner, existing, settings.stalledDays);
    const starter = buildProjectMapStarter(project);
    const relFile =
      parsed.data.location === 'dot_ai' ? `.ai/${PROJECT_MAP_FILE_NAME}` : PROJECT_MAP_FILE_NAME;
    const targetPath = path.join(existing.path, ...relFile.split('/'));
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, starter, 'utf8');

    await scheduler.collectProject(existing.id, false);
    const map = collectProjectMapSnapshot(existing.path);
    return { ok: true, file: relFile, targetPath, map, raw: starter };
  });

  // -------------------------------------------------------------------------
  // MCP & External Runtime Push Integration (local-only, by normalized path)
  // -------------------------------------------------------------------------
  const findProjectByPath = (rawPath: string): ProjectRow | undefined => {
    const norm = normalizeProjectPath(rawPath);
    return db.get<ProjectRow>('SELECT * FROM projects WHERE path_key = ?', norm.pathKey);
  };

  app.get('/api/mcp/info', (req) => {
    const hostHeader = req.headers.host || `127.0.0.1:${PORT}`;
    const serverUrl = `http://${hostHeader}`;
    const mcpEntryPath = path.join(PROJECT_ROOT, 'dist', 'server', 'mcp.js');
    const configJson = buildMcpConfigJson(mcpEntryPath, serverUrl);
    const globalRuleSnippet = buildGlobalRuleSnippet();
    const projectMapRuleSnippet = buildProjectMapRuleSnippet();
    const runtimeCurlSnippet = `curl -fsS -X POST ${serverUrl}/api/runtime/report -H "Content-Type: application/json" -d "{\\"path\\":\\"$(pwd)\\",\\"status\\":\\"running\\",\\"url\\":\\"http://127.0.0.1:3000\\"}" >/dev/null 2>&1 || true`;
    return {
      mcpEntryPath,
      serverUrl,
      configJson,
      globalRuleSnippet,
      projectMapRuleSnippet,
      runtimeCurlSnippet,
    };
  });

  const mcpPathSchema = z.object({ path: z.string().min(1).max(1000) });

  app.post('/api/mcp/context', async (req, reply) => {
    const parsed = mcpPathSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '请提供有效的 projectPath' });
    const row = findProjectByPath(parsed.data.path);
    if (!row) {
      return reply.code(404).send({
        registered: false,
        error: '该项目尚未在 AI-Center 收录，已忽略。如需追踪请先在界面导入该目录。',
      });
    }
    const { markdown, fileName } = await buildProjectContextPayload(row);
    return { registered: true, projectId: row.id, name: row.name, fileName, markdown };
  });

  const mcpProgressSchema = z.object({
    path: z.string().min(1).max(1000),
    content: z.string().trim().min(1).max(4000),
    pin: z.boolean().optional(),
  });

  app.post('/api/mcp/progress', (req, reply) => {
    const parsed = mcpProgressSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '进展参数无效' });
    if (containsLikelySecret(parsed.data.content)) {
      return reply.code(400).send({ error: '检测到疑似密钥或 Token 明文，已拒绝记录。请仅描述存放位置。' });
    }
    const row = findProjectByPath(parsed.data.path);
    if (!row) {
      return reply.code(404).send({
        registered: false,
        error: '该项目尚未在 AI-Center 收录，已忽略。',
      });
    }
    const shouldPin = parsed.data.pin !== false;
    const now = Date.now();
    const noteId = db.transaction(() => {
      if (shouldPin) {
        db.run(
          "UPDATE notes SET pinned = 0 WHERE project_id = ? AND kind = 'progress' AND pinned = 1",
          row.id,
        );
      }
      const res = db.run(
        "INSERT INTO notes (project_id, kind, content, pinned, created_at) VALUES (?, 'progress', ?, ?, ?)",
        row.id,
        parsed.data.content,
        shouldPin ? 1 : 0,
        now,
      );
      upsertSearchEntry(db, 'note', String(res.lastInsertRowid), row.id, now, parsed.data.content);
      db.run('UPDATE projects SET last_active_at = ?, updated_at = ? WHERE id = ?', now, now, row.id);
      return res.lastInsertRowid;
    });
    sse.broadcast('project_updated', { projectId: row.id });
    return reply.code(201).send({ ok: true, registered: true, projectId: row.id, noteId, pinned: shouldPin });
  });

  const mcpNoteSchema = z.object({
    path: z.string().min(1).max(1000),
    kind: z.enum(['decision', 'milestone', 'abandon', 'progress']),
    content: z.string().trim().min(1).max(4000),
  });

  app.post('/api/mcp/note', (req, reply) => {
    const parsed = mcpNoteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '笔记参数无效' });
    if (containsLikelySecret(parsed.data.content)) {
      return reply.code(400).send({ error: '检测到疑似密钥或 Token 明文，已拒绝记录。' });
    }
    const row = findProjectByPath(parsed.data.path);
    if (!row) {
      return reply.code(404).send({
        registered: false,
        error: '该项目尚未在 AI-Center 收录，已忽略。',
      });
    }
    const now = Date.now();
    const noteId = db.transaction(() => {
      const res = db.run(
        'INSERT INTO notes (project_id, kind, content, pinned, created_at) VALUES (?, ?, ?, 0, ?)',
        row.id,
        parsed.data.kind,
        parsed.data.content,
        now,
      );
      upsertSearchEntry(db, 'note', String(res.lastInsertRowid), row.id, now, parsed.data.content);
      db.run('UPDATE projects SET last_active_at = ?, updated_at = ? WHERE id = ?', now, now, row.id);
      return res.lastInsertRowid;
    });
    sse.broadcast('project_updated', { projectId: row.id });
    return reply.code(201).send({ ok: true, registered: true, projectId: row.id, noteId });
  });

  const mcpChecklistSchema = z.object({
    path: z.string().min(1).max(1000),
    label: z.string().trim().min(1).max(120),
    value: z.string().max(2000).optional(),
    note: z.string().max(1000).optional(),
    done: z.boolean().optional(),
  });

  app.post('/api/mcp/checklist', (req, reply) => {
    const parsed = mcpChecklistSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '待办参数无效' });
    if (
      containsLikelySecret(parsed.data.label) ||
      containsLikelySecret(parsed.data.value) ||
      containsLikelySecret(parsed.data.note)
    ) {
      return reply.code(400).send({ error: '检测到疑似密钥或 Token 明文，已拒绝记录。请仅写键名或存放位置。' });
    }
    const row = findProjectByPath(parsed.data.path);
    if (!row) {
      return reply.code(404).send({
        registered: false,
        error: '该项目尚未在 AI-Center 收录，已忽略。',
      });
    }
    const store = parseConfigBoardStore(row.config_board);
    const now = Date.now();
    const labelLower = parsed.data.label.toLowerCase();
    const existingIdx = store.items.findIndex((i) => i.label.toLowerCase() === labelLower);
    let itemId: string;
    if (existingIdx >= 0) {
      const prev = store.items[existingIdx];
      itemId = prev.id;
      store.items[existingIdx] = {
        ...prev,
        label: parsed.data.label,
        value: parsed.data.value !== undefined ? parsed.data.value.trim() : prev.value,
        note: parsed.data.note !== undefined ? (parsed.data.note.trim() || null) : prev.note,
        done: parsed.data.done ?? prev.done,
        updatedAt: now,
      };
    } else {
      if (store.items.length >= 60) {
        return reply.code(400).send({ error: '该项目的待办清单已达 60 条上限' });
      }
      itemId = crypto.randomUUID();
      store.items.push({
        id: itemId,
        label: parsed.data.label,
        value: parsed.data.value?.trim() ?? '',
        note: parsed.data.note?.trim() || null,
        done: parsed.data.done ?? false,
        createdAt: now,
        updatedAt: now,
      });
    }
    db.run(
      'UPDATE projects SET config_board = ?, updated_at = ? WHERE id = ?',
      serializeConfigBoardStore(store),
      now,
      row.id,
    );
    sse.broadcast('project_updated', { projectId: row.id });
    return {
      ok: true,
      registered: true,
      projectId: row.id,
      itemId,
      updated: existingIdx >= 0,
    };
  });

  const mcpProjectMapSchema = z.object({
    path: z.string().min(1).max(1000),
    markdown: z.string().max(64_000).optional(),
    stage: z.enum(['ready', 'wip', 'experiment', 'shelved']).optional(),
    progress: z.number().min(0).max(100).optional(),
    focus: z.string().max(240).optional(),
    overview: z.string().max(600).optional(),
    modules: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(120),
          status: z.enum(['done', 'in_progress', 'blocked', 'todo']),
          detail: z.string().max(300).optional(),
        }),
      )
      .max(40)
      .optional(),
    nextSteps: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
    blockers: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
    decisions: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
  });

  app.post('/api/mcp/project-map', async (req, reply) => {
    const parsed = mcpProjectMapSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '项目地图参数无效' });

    const row = findProjectByPath(parsed.data.path);
    if (!row) {
      return reply.code(404).send({
        registered: false,
        error: '该项目尚未在 AI-Center 收录，已忽略。',
      });
    }
    if (!fs.existsSync(row.path) || !fs.statSync(row.path).isDirectory()) {
      return reply.code(400).send({ error: '项目目录不存在，无法写入项目地图' });
    }

    const content = parsed.data.markdown?.trim()
      ? `${parsed.data.markdown.trimEnd()}\n`
      : renderProjectMapMarkdown({
          projectName: row.name,
          stage: parsed.data.stage ?? row.stage,
          progress: parsed.data.progress ?? null,
          focus: parsed.data.focus ?? null,
          overview: parsed.data.overview ?? row.summary,
          modules: parsed.data.modules?.map((m) => ({
            name: m.name,
            status: m.status,
            detail: m.detail?.trim() || null,
          })),
          nextSteps: parsed.data.nextSteps,
          blockers: parsed.data.blockers,
          decisions: parsed.data.decisions,
        });

    if (containsLikelySecret(content)) {
      return reply
        .code(400)
        .send({ error: '检测到疑似密钥或 Token 明文，已拒绝写入项目地图。' });
    }

    const existingRaw = findAndReadProjectMap(row.path);
    const relFile = existingRaw?.file ?? PROJECT_MAP_FILE_NAME;
    const targetPath = existingRaw?.fullPath ?? path.join(row.path, PROJECT_MAP_FILE_NAME);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content, 'utf8');

    const now = Date.now();
    db.run('UPDATE projects SET last_active_at = ?, updated_at = ? WHERE id = ?', now, now, row.id);
    await scheduler.collectProject(row.id, false);
    const map = collectProjectMapSnapshot(row.path);

    return { ok: true, registered: true, projectId: row.id, file: relFile, map };
  });

  const runtimeReportSchema = z.object({
    path: z.string().min(1).max(1000),
    status: z.enum(['running', 'stopped']),
    url: z.string().max(500).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    command: z.string().max(300).optional(),
  });

  app.post('/api/runtime/report', (req, reply) => {
    const parsed = runtimeReportSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '运行状态参数无效' });
    const row = findProjectByPath(parsed.data.path);
    if (!row) {
      return reply.code(404).send({
        registered: false,
        error: '该项目尚未在 AI-Center 收录，已忽略。',
      });
    }
    let resolvedUrl: string | null = null;
    if (parsed.data.url?.trim()) {
      if (!isSafeHttpUrl(parsed.data.url)) {
        return reply.code(400).send({ error: '仅支持 http:// 或 https:// 地址' });
      }
      resolvedUrl = parsed.data.url.trim();
    } else if (parsed.data.port) {
      resolvedUrl = `http://127.0.0.1:${parsed.data.port}`;
    }
    const reportedRuntime = runner.reportExternalRuntime(row.id, {
      running: parsed.data.status === 'running',
      url: resolvedUrl,
      command: parsed.data.command?.trim() || null,
    });
    return { ok: true, registered: true, projectId: row.id, reportedRuntime };
  });

  // Project README
  app.get('/api/projects/:id/readme', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const readme = readProjectReadme(existing.path);
    return {
      readme,
      detectedRunCommand: detectRunCommand(existing.path),
    };
  });

  // Start / stop / logs / quick-open
  const runBodySchema = z.object({ command: z.string().min(1).max(300).optional() }).optional();

  app.post('/api/projects/:id/run', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const parsed = runBodySchema.safeParse(req.body);
    const cmd = parsed.success ? parsed.data?.command : undefined;
    const effectiveCmd = cmd || existing.run_command || detectRunCommand(existing.path);
    if (!effectiveCmd) {
      return reply.code(400).send({ error: '未检测到默认启动命令，请在项目详情中手动填写启动命令' });
    }
    try {
      const runtime = runner.start(id, existing.path, effectiveCmd);
      return { runtime };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/stop', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const runtime = await runner.stop(id);
    return { runtime };
  });

  app.get('/api/projects/:id/logs', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    return runner.getLogs(id);
  });

  const openSchema = z.object({ target: z.enum(['finder', 'terminal', 'cursor', 'vscode']) });

  app.post('/api/projects/:id/open', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });
    const parsed = openSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '无效的打开目标' });
    try {
      await openProjectIn(existing.path, parsed.data.target);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // Mark project seen
  app.post('/api/projects/:id/seen', (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '项目不存在' });

    const now = Date.now();
    db.run('UPDATE projects SET last_seen_at = ?, updated_at = ? WHERE id = ?', now, now, id);
    sse.broadcast('project_seen', { projectId: id, lastSeenAt: now });
    return { ok: true, lastSeenAt: now };
  });

  // Project dossier
  app.get('/api/projects/:id/dossier', (req, reply) => {
    const { id } = req.params as { id: string };
    const projectRow = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!projectRow) return reply.code(404).send({ error: '项目不存在' });

    const settings = loadSettings(db);
    const project = buildProjectDTO(db, scheduler, runner, projectRow, settings.stalledDays);

    const sessionRows = db.all<WorkSessionRow>(
      'SELECT * FROM work_sessions WHERE project_id = ? ORDER BY started_at DESC LIMIT 100',
      id,
    );
    const eventRows = db.all<EventRow>(
      'SELECT * FROM events WHERE project_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 500',
      id,
    );
    const eventsBySession = new Map<number, EventDTO[]>();
    const orphanEvents: EventDTO[] = [];
    for (const ev of eventRows) {
      const dto = mapEvent(ev);
      if (ev.work_session_id) {
        const list = eventsBySession.get(ev.work_session_id) ?? [];
        list.push(dto);
        eventsBySession.set(ev.work_session_id, list);
      } else {
        orphanEvents.push(dto);
      }
    }

    const emptyMetrics: WorkSessionMetrics = {
      topDirs: [],
      depAdded: 0,
      depRemoved: 0,
      depChanged: 0,
      versionChanges: [],
      tagsAdded: [],
    };
    const workSessions: WorkSessionDTO[] = sessionRows.map((s) => ({
      id: s.id,
      projectId: s.project_id,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      commitCount: s.commit_count,
      fileCount: s.file_count,
      metrics: parseJson<WorkSessionMetrics>(s.metrics, emptyMetrics),
      summary: s.summary ?? '',
      edited: s.edited === 1,
      events: eventsBySession.get(s.id) ?? [],
    }));

    const noteRows = db.all<NoteRow>(
      'SELECT * FROM notes WHERE project_id = ? ORDER BY pinned DESC, created_at DESC',
      id,
    );
    const notes = noteRows.map(mapNote);
    const pinnedProgress = notes.find((n) => n.kind === 'progress' && n.pinned) ?? null;

    return {
      project,
      pinnedProgress,
      workSessions,
      orphanEvents,
      notes,
    };
  });

  // Edit work session summary (manual or optional M4 LLM)
  const patchSessionSchema = z.object({
    summary: z.string().min(1).max(500).optional(),
    generateLlm: z.boolean().optional(),
  });

  app.patch('/api/work-sessions/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = db.get<WorkSessionRow>('SELECT * FROM work_sessions WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '工作片段不存在' });

    const parsed = patchSessionSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });

    let nextSummary = parsed.data.summary;
    if (parsed.data.generateLlm) {
      const settings = loadSettings(db);
      const evs = db.all<EventRow>(
        'SELECT title FROM events WHERE work_session_id = ? ORDER BY occurred_at ASC',
        id,
      );
      const llmText = await generateLlmSessionSummary(
        settings,
        existing.summary ?? '',
        evs.map((e) => e.title),
      );
      if (!llmText) {
        return reply.code(400).send({ error: '模型摘要未启用或调用失败' });
      }
      nextSummary = llmText;
    }

    if (!nextSummary) return reply.code(400).send({ error: '请提供摘要内容' });

    db.run(
      'UPDATE work_sessions SET summary = ?, edited = 1 WHERE id = ?',
      nextSummary.trim(),
      id,
    );
    sse.broadcast('project_updated', { projectId: existing.project_id });
    return { ok: true, id, summary: nextSummary.trim(), edited: true };
  });

  // Events query
  app.get('/api/events', (req) => {
    const q = req.query as { project?: string; type?: string; since?: string; limit?: string };
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.project) {
      clauses.push('project_id = ?');
      params.push(q.project);
    }
    if (q.type) {
      clauses.push('type = ?');
      params.push(q.type);
    }
    if (q.since) {
      const sinceNum = Number(q.since);
      if (!Number.isNaN(sinceNum)) {
        clauses.push('occurred_at >= ?');
        params.push(sinceNum);
      }
    }

    const limit = Math.min(200, Math.max(1, Number(q.limit) || 100));
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.all<EventRow>(
      `SELECT * FROM events ${where} ORDER BY occurred_at DESC, id DESC LIMIT ?`,
      ...params,
      limit,
    );
    return { events: rows.map(mapEvent) };
  });

  // Unseen events grouped by project ("上次之后")
  app.get('/api/events/unseen', () => {
    const settings = loadSettings(db);
    const projects = db.all<ProjectRow>("SELECT * FROM projects WHERE status != 'archived'");
    const groups: Array<{ project: ProjectDTO; events: EventDTO[] }> = [];

    for (const p of projects) {
      const evs = db.all<EventRow>(
        `SELECT * FROM events
         WHERE project_id = ? AND backfill = 0 AND detected_at > COALESCE(?, 0)
         ORDER BY occurred_at DESC, id DESC
         LIMIT 100`,
        p.id,
        p.last_seen_at,
      );
      if (evs.length > 0) {
        groups.push({
          project: buildProjectDTO(db, scheduler, runner, p, settings.stalledDays),
          events: evs.map(mapEvent),
        });
      }
    }

    groups.sort(
      (a, b) =>
        (b.events[0]?.detectedAt ?? 0) - (a.events[0]?.detectedAt ?? 0),
    );
    return { groups };
  });

  // Mark all seen
  app.post('/api/events/seen-all', () => {
    const now = Date.now();
    db.run('UPDATE projects SET last_seen_at = ?, updated_at = ?', now, now);
    sse.broadcast('seen_all', { lastSeenAt: now });
    return { ok: true, lastSeenAt: now };
  });

  // Notes CRUD
  const createNoteSchema = z.object({
    kind: z.enum(['progress', 'decision', 'abandon', 'milestone']),
    content: z.string().min(1).max(4000),
    pinned: z.boolean().optional(),
  });

  app.post('/api/projects/:id/notes', (req, reply) => {
    const { id } = req.params as { id: string };
    const project = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
    if (!project) return reply.code(404).send({ error: '项目不存在' });

    const parsed = createNoteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '笔记参数无效' });

    const now = Date.now();
    const shouldPin = parsed.data.kind === 'progress' && Boolean(parsed.data.pinned);

    const noteId = db.transaction(() => {
      if (shouldPin) {
        db.run(
          "UPDATE notes SET pinned = 0 WHERE project_id = ? AND kind = 'progress' AND pinned = 1",
          id,
        );
      }
      const res = db.run(
        'INSERT INTO notes (project_id, kind, content, pinned, created_at) VALUES (?, ?, ?, ?, ?)',
        id,
        parsed.data.kind,
        parsed.data.content.trim(),
        shouldPin ? 1 : 0,
        now,
      );
      upsertSearchEntry(db, 'note', String(res.lastInsertRowid), id, now, parsed.data.content.trim());
      return res.lastInsertRowid;
    });

    const row = db.get<NoteRow>('SELECT * FROM notes WHERE id = ?', noteId)!;
    sse.broadcast('project_updated', { projectId: id });
    return reply.code(201).send({ note: mapNote(row) });
  });

  const patchNoteSchema = z.object({
    content: z.string().min(1).max(4000).optional(),
    kind: z.enum(['progress', 'decision', 'abandon', 'milestone']).optional(),
    pinned: z.boolean().optional(),
  });

  app.patch('/api/notes/:id', (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = db.get<NoteRow>('SELECT * FROM notes WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '笔记不存在' });

    const parsed = patchNoteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });

    const nextKind = parsed.data.kind ?? existing.kind;
    const nextContent = parsed.data.content?.trim() ?? existing.content;
    const nextPinned =
      nextKind === 'progress'
        ? parsed.data.pinned !== undefined
          ? parsed.data.pinned
          : existing.pinned === 1
        : false;

    db.transaction(() => {
      if (nextPinned) {
        db.run(
          "UPDATE notes SET pinned = 0 WHERE project_id = ? AND kind = 'progress' AND pinned = 1 AND id != ?",
          existing.project_id,
          id,
        );
      }
      db.run(
        'UPDATE notes SET kind = ?, content = ?, pinned = ? WHERE id = ?',
        nextKind,
        nextContent,
        nextPinned ? 1 : 0,
        id,
      );
      upsertSearchEntry(db, 'note', String(id), existing.project_id, existing.created_at, nextContent);
    });

    const row = db.get<NoteRow>('SELECT * FROM notes WHERE id = ?', id)!;
    sse.broadcast('project_updated', { projectId: existing.project_id });
    return { note: mapNote(row) };
  });

  app.delete('/api/notes/:id', (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = db.get<NoteRow>('SELECT * FROM notes WHERE id = ?', id);
    if (!existing) return reply.code(404).send({ error: '笔记不存在' });

    db.transaction(() => {
      deleteSearchEntry(db, 'note', String(id));
      db.run('DELETE FROM notes WHERE id = ?', id);
    });
    sse.broadcast('project_updated', { projectId: existing.project_id });
    return { ok: true };
  });

  // Filesystem directory browser
  app.post('/api/fs/pick-folders', async (_req, reply) => {
    try {
      return await pickNativeFolders();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get('/api/fs/list', (req, reply) => {
    const q = req.query as { path?: string };
    const roots = db.all<RootRow>('SELECT * FROM roots').map((r) => r.path);
    const importedKeys = new Set(
      db.all<{ path_key: string }>('SELECT path_key FROM projects').map((r) => r.path_key),
    );
    try {
      return listSubdirectories(q.path, roots, importedKeys);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'PATH_OUT_OF_BOUNDS') {
        return reply.code(403).send({ error: '仅允许浏览用户主目录或已配置的扫描根下的路径' });
      }
      return reply.code(404).send({ error: '目录不存在或无权读取' });
    }
  });

  // Roots CRUD
  app.get('/api/roots', () => {
    return { roots: db.all<RootRow>('SELECT * FROM roots ORDER BY created_at DESC') };
  });

  const addRootSchema = z.object({
    path: z.string().min(1),
    depth: z.number().int().min(1).max(2).default(1),
  });

  app.post('/api/roots', (req, reply) => {
    const parsed = addRootSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数无效' });
    const norm = normalizeProjectPath(parsed.data.path);
    if (!norm.exists || !fs.statSync(norm.path).isDirectory()) {
      return reply.code(400).send({ error: '目录不存在' });
    }
    const now = Date.now();
    db.run(
      'INSERT INTO roots (path, depth, created_at) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET depth = excluded.depth',
      norm.path,
      parsed.data.depth,
      now,
    );
    const row = db.get<RootRow>('SELECT * FROM roots WHERE path = ?', norm.path)!;
    return reply.code(201).send({ root: row });
  });

  app.delete('/api/roots/:id', (req) => {
    const id = Number((req.params as { id: string }).id);
    db.run('DELETE FROM roots WHERE id = ?', id);
    return { ok: true };
  });

  // Discovery scan
  const scanSchema = z.object({
    mode: z.enum(['container', 'home']).default('container'),
    path: z.string().optional(),
    depth: z.number().int().min(1).max(4).default(1),
    saveRoot: z.boolean().optional(),
  });

  app.post('/api/discovery/scan', (req, reply) => {
    const parsed = scanSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '扫描参数无效' });

    const { mode, depth, saveRoot } = parsed.data;
    const rawPath = parsed.data.path ?? '';
    const roots = db.all<RootRow>('SELECT * FROM roots').map((r) => r.path);
    if (mode === 'container') {
      if (!rawPath.trim()) return reply.code(400).send({ error: '请提供要扫描的父目录路径' });
      const norm = normalizeProjectPath(rawPath);
      if (!isPathAllowedForBrowse(norm.path, roots)) {
        return reply.code(403).send({ error: '仅允许扫描用户主目录或已配置扫描根下的路径' });
      }
      if (saveRoot && norm.exists) {
        db.run(
          'INSERT INTO roots (path, depth, created_at) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET depth = excluded.depth',
          norm.path,
          Math.min(2, depth),
          Date.now(),
        );
      }
    }

    const settings = loadSettings(db);
    const importedKeys = new Set(
      db.all<{ path_key: string }>('SELECT path_key FROM projects').map((r) => r.path_key),
    );
    const ac = new AbortController();
    req.raw.on('close', () => ac.abort());

    try {
      const result = scanForProjects(rawPath, depth, {
        mode,
        ignores: settings.ignores,
        importedPathKeys: importedKeys,
        signal: ac.signal,
      });
      return result;
    } catch {
      return reply.code(404).send({ error: '扫描目录不存在或不可读' });
    }
  });

  // Global search (FTS5)
  app.get('/api/search', (req) => {
    const q = ((req.query as { q?: string }).q ?? '').trim();
    if (!q) return { query: '', groups: [] };

    const ftsQuery = sanitizeFtsQuery(q);
    if (!ftsQuery) return { query: q, groups: [] };

    let hits: Array<{
      entity_type: 'project' | 'event' | 'note';
      entity_id: string;
      project_id: string;
      occurred_at: number;
      snippet: string;
    }> = [];

    try {
      hits = db.all(
        `SELECT entity_type, entity_id, project_id, occurred_at,
                snippet(search_index, 4, '<mark>', '</mark>', '…', 20) AS snippet
         FROM search_index
         WHERE search_index MATCH ?
         ORDER BY bm25(search_index), occurred_at DESC
         LIMIT 100`,
        ftsQuery,
      );
    } catch {
      hits = [];
    }

    const projectsMap = new Map<string, ProjectRow>();
    for (const p of db.all<ProjectRow>('SELECT * FROM projects')) {
      projectsMap.set(p.id, p);
    }

    const grouped = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        projectPath: string;
        items: Array<{
          entityType: 'project' | 'event' | 'note';
          entityId: string;
          occurredAt: number;
          snippet: string;
        }>;
      }
    >();

    for (const h of hits) {
      const proj = projectsMap.get(h.project_id);
      if (!proj) continue;
      let group = grouped.get(proj.id);
      if (!group) {
        group = {
          projectId: proj.id,
          projectName: proj.name,
          projectPath: proj.path,
          items: [],
        };
        grouped.set(proj.id, group);
      }
      group.items.push({
        entityType: h.entity_type,
        entityId: h.entity_id,
        occurredAt: h.occurred_at,
        snippet: h.snippet,
      });
    }

    return { query: q, groups: [...grouped.values()] };
  });

  // Health & status
  app.get('/api/status', () => {
    const counts = db.get<{ total: number; active: number; missing: number }>(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN path_state = 'missing' THEN 1 ELSE 0 END) AS missing
       FROM projects`,
    );
    return {
      driver: db.driver,
      platform: process.platform,
      sseClients: sse.clientCount,
      projects: counts ?? { total: 0, active: 0, missing: 0 },
      scheduler: scheduler.getStatus(),
    };
  });

  // Settings (never return plaintext llmApiKey to the browser)
  const sanitizeSettings = (s: ReturnType<typeof loadSettings>) => ({
    ...s,
    llmApiKey: '',
    hasLlmApiKey: Boolean(s.llmApiKey && s.llmApiKey.trim()),
  });

  app.get('/api/settings', () => {
    return { settings: sanitizeSettings(loadSettings(db)) };
  });

  const settingsPatchSchema = z.object({
    pollIntervalSec: z.number().int().min(15).max(3600).optional(),
    debounceMs: z.number().int().min(200).max(10000).optional(),
    sessionGapMinutes: z.number().int().min(10).max(1440).optional(),
    stalledDays: z.number().int().min(1).max(365).optional(),
    maxWatchFiles: z.number().int().min(1000).max(500000).optional(),
    backfillCommits: z.number().int().min(0).max(2000).optional(),
    ignores: z.array(z.string().min(1)).optional(),
    notificationsEnabled: z.boolean().optional(),
    retentionDays: z.number().int().min(0).max(3650).optional(),
    llmSummaryEnabled: z.boolean().optional(),
    llmApiUrl: z.string().optional(),
    llmModel: z.string().optional(),
    llmApiKey: z.string().optional(),
    clearLlmApiKey: z.boolean().optional(),
  });

  app.put('/api/settings', (req, reply) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '设置项无效' });
    const { clearLlmApiKey, llmApiKey, ...rest } = parsed.data;
    const patch: Record<string, unknown> = { ...rest };
    if (clearLlmApiKey) {
      patch.llmApiKey = '';
    } else if (typeof llmApiKey === 'string' && llmApiKey.trim().length > 0) {
      patch.llmApiKey = llmApiKey.trim();
    }
    const next = saveSettings(db, patch);
    if (parsed.data.pollIntervalSec !== undefined) {
      scheduler.reschedulePoll();
    }
    sse.broadcast('settings_updated', {});
    return { settings: sanitizeSettings(next) };
  });
}

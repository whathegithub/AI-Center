import fs from 'node:fs';
import type { SqliteAdapter } from '../db/index.js';
import { loadSettings } from '../db/index.js';
import { upsertSearchEntry } from '../db/schema.js';
import type { SseHub } from '../sse.js';
import type {
  ChangelogSnapshot,
  CollectorName,
  FileTreeSnapshot,
  GitSnapshot,
  ManifestSnapshot,
  ProjectMapSnapshot,
  ProjectRow,
} from '../types.js';
import { collectChangelogSnapshot } from './changelog.js';
import { collectFileTreeSnapshot } from './filetree.js';
import { collectGitSnapshot } from './git.js';
import { collectManifestSnapshot } from './manifest.js';
import { collectProjectMapSnapshot } from './projectMap.js';
import { ProjectWatcherManager } from './watcher.js';
import {
  buildBaselineGitEvents,
  diffChangelogSnapshots,
  diffFileTreeSnapshots,
  diffGitSnapshots,
  diffManifestSnapshots,
  diffProjectMapSnapshots,
  type CandidateEvent,
} from '../diff/index.js';
import { detectProjectStack, extractProjectSummary } from '../dossier/identity.js';
import { recomputeWorkSessions, sealInactiveSessions } from '../dossier/sessions.js';

const MAX_CONCURRENCY = 3;

export class CollectionScheduler {
  private watchers: ProjectWatcherManager;
  private pollTimer: NodeJS.Timeout | null = null;
  private inFlight = new Set<string>();
  private inFlightPromises = new Set<Promise<void>>();
  private pending = new Set<string>();
  private queue: Array<{ projectId: string; isBaseline: boolean }> = [];
  private activeWorkers = 0;
  private stopped = false;
  private permissionWarnings = new Map<string, string>();
  private lastPollAt: number | null = null;

  constructor(
    private db: SqliteAdapter,
    private sse: SseHub,
    private options?: { disableWatchers?: boolean },
  ) {
    this.watchers = new ProjectWatcherManager({
      onChange: (projectId) => {
        // Throttled activity heartbeat even if worktree path-set stays identical
        const now = Date.now();
        this.db.run(
          'UPDATE projects SET last_active_at = CASE WHEN last_active_at IS NULL OR ? - last_active_at > 60000 THEN ? ELSE last_active_at END, updated_at = ? WHERE id = ?',
          now,
          now,
          now,
          projectId,
        );
        this.enqueue(projectId, false);
      },
      onDegraded: (projectId, reason) => {
        this.sse.broadcast('watcher_degraded', { projectId, reason });
      },
    });
  }

  start(): void {
    const projects = this.db.all<ProjectRow>(
      "SELECT * FROM projects WHERE status = 'active'",
    );
    for (const p of projects) {
      this.enqueue(p.id, false);
    }
    this.reschedulePoll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.queue = [];
    this.pending.clear();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    await this.watchers.unwatchAll();
    if (this.inFlightPromises.size > 0) {
      await Promise.allSettled([...this.inFlightPromises]);
    }
  }

  reschedulePoll(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const settings = loadSettings(this.db);
    const intervalMs = Math.max(15, settings.pollIntervalSec) * 1000;
    this.pollTimer = setInterval(() => {
      this.runPollCycle();
    }, intervalMs);
    this.pollTimer.unref();
  }

  runPollCycle(): void {
    this.lastPollAt = Date.now();
    const settings = loadSettings(this.db);
    const active = this.db.all<ProjectRow>("SELECT * FROM projects WHERE status = 'active'");
    for (const p of active) {
      this.enqueue(p.id, false);
    }
    sealInactiveSessions(this.db, settings.sessionGapMinutes);
    if (settings.retentionDays > 0) {
      const cutoff = Date.now() - settings.retentionDays * 86_400_000;
      this.db.transaction(() => {
        const stale = this.db.all<{ id: number }>(
          "SELECT id FROM events WHERE type IN ('worktree_change', 'lockfile_changed') AND detected_at < ?",
          cutoff,
        );
        for (const row of stale) {
          this.db.run(
            "DELETE FROM search_index WHERE entity_type = 'event' AND entity_id = ?",
            String(row.id),
          );
        }
        this.db.run(
          "DELETE FROM events WHERE type IN ('worktree_change', 'lockfile_changed') AND detected_at < ?",
          cutoff,
        );
      });
    }
  }

  enqueue(projectId: string, isBaseline = false): void {
    if (this.stopped) return;
    if (this.inFlight.has(projectId)) {
      this.pending.add(projectId);
      return;
    }
    if (!this.queue.some((q) => q.projectId === projectId)) {
      this.queue.push({ projectId, isBaseline });
    }
    this.drainQueue();
  }

  unwatchProject(projectId: string): void {
    this.watchers.unwatch(projectId);
    this.permissionWarnings.delete(projectId);
  }

  getStatus() {
    return {
      lastPollAt: this.lastPollAt,
      inFlightCount: this.inFlight.size,
      queueLength: this.queue.length,
      degradedWatchers: this.watchers.getDegradedMap(),
      permissionWarnings: Object.fromEntries(this.permissionWarnings.entries()),
    };
  }

  isWatcherDegraded(projectId: string): boolean {
    return this.watchers.isDegraded(projectId);
  }

  private drainQueue(): void {
    while (!this.stopped && this.activeWorkers < MAX_CONCURRENCY && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (this.inFlight.has(next.projectId)) continue;
      this.inFlight.add(next.projectId);
      this.activeWorkers++;

      const job = this.collectProject(next.projectId, next.isBaseline).finally(() => {
        this.inFlight.delete(next.projectId);
        this.inFlightPromises.delete(job);
        this.activeWorkers--;
        if (!this.stopped && this.pending.has(next.projectId)) {
          this.pending.delete(next.projectId);
          this.enqueue(next.projectId, false);
        }
        this.drainQueue();
      });
      this.inFlightPromises.add(job);
    }
  }

  private readSnapshot<T>(projectId: string, collector: CollectorName): T | undefined {
    const row = this.db.get<{ payload: string }>(
      'SELECT payload FROM snapshots WHERE project_id = ? AND collector = ?',
      projectId,
      collector,
    );
    if (!row) return undefined;
    try {
      return JSON.parse(row.payload) as T;
    } catch {
      return undefined;
    }
  }

  private writeSnapshot(projectId: string, collector: CollectorName, takenAt: number, payload: unknown): void {
    this.db.run(
      `INSERT INTO snapshots (project_id, collector, taken_at, payload)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, collector) DO UPDATE SET taken_at = excluded.taken_at, payload = excluded.payload`,
      projectId,
      collector,
      takenAt,
      JSON.stringify(payload),
    );
  }

  private insertEvents(projectId: string, candidates: CandidateEvent[]): number {
    if (candidates.length === 0) return 0;
    let inserted = 0;

    this.db.transaction(() => {
      for (const ev of candidates) {
        const res = this.db.run(
          `INSERT OR IGNORE INTO events
            (project_id, type, dedupe_key, occurred_at, detected_at, backfill, title, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          projectId,
          ev.type,
          ev.dedupeKey,
          ev.occurredAt,
          ev.detectedAt,
          ev.backfill ? 1 : 0,
          ev.title,
          JSON.stringify(ev.payload),
        );
        if (res.changes > 0) {
          inserted++;
          const payloadText = extractSearchablePayload(ev.payload);
          upsertSearchEntry(
            this.db,
            'event',
            String(res.lastInsertRowid),
            projectId,
            ev.occurredAt,
            `${ev.title} ${payloadText}`,
          );
        }
      }
    });

    return inserted;
  }

  async collectProject(projectId: string, isBaseline: boolean): Promise<void> {
    if (this.stopped) return;
    const project = this.db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', projectId);
    if (!project || project.status !== 'active') {
      this.watchers.unwatch(projectId);
      return;
    }

    const now = Date.now();
    const settings = loadSettings(this.db);

    // Check path existence & readability
    let pathExists = false;
    try {
      fs.accessSync(project.path, fs.constants.R_OK);
      pathExists = fs.statSync(project.path).isDirectory();
      this.permissionWarnings.delete(projectId);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        this.permissionWarnings.set(
          projectId,
          `无权读取目录 ${project.path}（macOS 请在「系统设置 → 隐私与安全性」授予终端/应用磁盘访问权限）`,
        );
        return;
      }
      pathExists = false;
    }

    if (!pathExists) {
      this.watchers.unwatch(projectId);
      if (project.path_state !== 'missing') {
        this.db.run(
          "UPDATE projects SET path_state = 'missing', updated_at = ? WHERE id = ?",
          now,
          projectId,
        );
        this.insertEvents(projectId, [
          {
            type: 'path_missing',
            dedupeKey: `path:missing:${now}`,
            occurredAt: now,
            detectedAt: now,
            backfill: false,
            title: `项目路径已失效：${project.path}`,
            payload: { path: project.path },
          },
        ]);
        recomputeWorkSessions(this.db, projectId, settings.sessionGapMinutes, now);
        this.sse.broadcast('project_updated', { projectId, pathState: 'missing' });
      }
      return;
    }

    if (project.path_state === 'missing') {
      this.db.run(
        "UPDATE projects SET path_state = 'ok', updated_at = ? WHERE id = ?",
        now,
        projectId,
      );
      this.insertEvents(projectId, [
        {
          type: 'path_restored',
          dedupeKey: `path:restored:${now}`,
          occurredAt: now,
          detectedAt: now,
          backfill: false,
          title: `项目路径已恢复：${project.path}`,
          payload: { path: project.path },
        },
      ]);
      this.sse.broadcast('project_updated', { projectId, pathState: 'ok' });
    }

    const prevGit = this.readSnapshot<GitSnapshot>(projectId, 'git');
    const prevManifest = this.readSnapshot<ManifestSnapshot>(projectId, 'manifest');
    const prevChangelog = this.readSnapshot<ChangelogSnapshot>(projectId, 'changelog');
    const prevFileTree = this.readSnapshot<FileTreeSnapshot>(projectId, 'filetree');
    const prevProjectMap = this.readSnapshot<ProjectMapSnapshot>(projectId, 'project_map');

    const effectiveBaseline = isBaseline || (!prevGit && !prevManifest && !prevFileTree);

    // 1. Collect all snapshots
    const nextGit = await collectGitSnapshot(project.path, prevGit, {
      isBaseline: effectiveBaseline,
      backfillLimit: settings.backfillCommits,
    });
    const nextManifest = collectManifestSnapshot(project.path);
    const nextChangelog = collectChangelogSnapshot(project.path);
    const nextProjectMap = collectProjectMapSnapshot(project.path);
    const nextFileTree = nextGit.isRepo
      ? undefined
      : await collectFileTreeSnapshot(project.path, settings.ignores, prevFileTree);

    // 2. Compute diff events
    const candidates: CandidateEvent[] = [];
    if (effectiveBaseline) {
      candidates.push(...buildBaselineGitEvents(nextGit, now));
    } else {
      if (prevGit) {
        candidates.push(...(await diffGitSnapshots(project.path, prevGit, nextGit, now)));
      }
      if (prevManifest) {
        candidates.push(...diffManifestSnapshots(prevManifest, nextManifest, now));
      }
      if (prevChangelog) {
        candidates.push(...diffChangelogSnapshots(prevChangelog, nextChangelog, now));
      }
      if (prevProjectMap) {
        candidates.push(...diffProjectMapSnapshots(prevProjectMap, nextProjectMap, now));
      } else if (nextProjectMap.exists) {
        candidates.push(
          ...diffProjectMapSnapshots(
            {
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
            },
            nextProjectMap,
            now,
          ),
        );
      }
      if (!nextGit.isRepo && prevFileTree && nextFileTree) {
        candidates.push(...diffFileTreeSnapshots(prevFileTree, nextFileTree, now));
      }
    }

    // 3. Persist snapshots (strip transient recentCommits before saving)
    if (this.stopped) return;
    const { recentCommits: _rc, overflowCommits: _oc, ...gitToStore } = nextGit;
    this.writeSnapshot(projectId, 'git', now, gitToStore);
    this.writeSnapshot(projectId, 'manifest', now, nextManifest);
    this.writeSnapshot(projectId, 'changelog', now, nextChangelog);
    this.writeSnapshot(projectId, 'project_map', now, nextProjectMap);
    if (nextFileTree) {
      this.writeSnapshot(projectId, 'filetree', now, nextFileTree);
    }

    // 4. Refresh identity (auto summary + stack)
    const stack = await detectProjectStack(project.path, nextManifest, nextGit.isRepo, nextFileTree);
    let summary = project.summary;
    let summarySource = project.summary_source;
    if (summarySource !== 'manual') {
      const autoSummary = extractProjectSummary(project.path, nextManifest);
      if (autoSummary) {
        summary = autoSummary;
        summarySource = 'auto';
      }
    }

    // 5. Insert events & recompute work sessions if needed
    const insertedCount = this.insertEvents(projectId, candidates);

    const latestEventTs = candidates.reduce(
      (max, ev) => (ev.occurredAt > max ? ev.occurredAt : max),
      project.last_active_at ?? 0,
    );
    const nextLastActive = latestEventTs > 0 ? latestEventTs : project.last_active_at ?? now;

    this.db.run(
      `UPDATE projects
       SET summary = ?, summary_source = ?, stack = ?, last_active_at = ?, updated_at = ?
       WHERE id = ?`,
      summary,
      summarySource,
      JSON.stringify(stack),
      nextLastActive,
      now,
      projectId,
    );
    const projectMapTokens = nextProjectMap.exists
      ? [
          nextProjectMap.focus ?? '',
          nextProjectMap.overview ?? '',
          ...nextProjectMap.modules.map((m) => `${m.name} ${m.detail ?? ''}`),
        ].join(' ')
      : '';

    upsertSearchEntry(
      this.db,
      'project',
      projectId,
      projectId,
      nextLastActive,
      `${project.name} ${summary ?? ''} ${stack.join(' ')} ${projectMapTokens}`,
    );

    const projectMapChanged =
      prevProjectMap?.exists !== nextProjectMap.exists ||
      prevProjectMap?.hash !== nextProjectMap.hash;

    if (insertedCount > 0) {
      recomputeWorkSessions(this.db, projectId, settings.sessionGapMinutes, now);
      this.sse.broadcast('events_added', { projectId, count: insertedCount });
    } else if (effectiveBaseline || projectMapChanged) {
      this.sse.broadcast('project_updated', { projectId });
    }

    // 6. Ensure watcher is running
    if (!this.options?.disableWatchers && !this.watchers.isDegraded(projectId)) {
      this.watchers.watch(projectId, project.path, {
        ignores: settings.ignores,
        debounceMs: settings.debounceMs,
        maxWatchFiles: settings.maxWatchFiles,
        gitDir: nextGit.gitDir,
        gitCommonDir: nextGit.gitCommonDir,
      });
    }
  }
}

function extractSearchablePayload(payload: Record<string, unknown>): string {
  const tokens: string[] = [];
  for (const key of ['subject', 'author', 'name', 'file', 'from', 'to', 'branch']) {
    const val = payload[key];
    if (typeof val === 'string') tokens.push(val);
  }
  return tokens.join(' ');
}

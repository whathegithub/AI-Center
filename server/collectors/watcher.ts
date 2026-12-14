import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { DATA_DIR, isSubpath } from '../config.js';
import { matchesIgnore } from './filetree.js';

export interface WatchCallbacks {
  onChange: (projectId: string) => void;
  onDegraded: (projectId: string, reason: string) => void;
}

interface ProjectWatchHandle {
  projectPath: string;
  workspaceWatcher: FSWatcher;
  gitWatcher: FSWatcher | null;
  debounceTimer: NodeJS.Timeout | null;
  watchedCount: number;
  degraded: boolean;
  degradedReason?: string;
}

export class ProjectWatcherManager {
  private handles = new Map<string, ProjectWatchHandle>();

  constructor(private callbacks: WatchCallbacks) {}

  watch(
    projectId: string,
    projectPath: string,
    options: {
      ignores: string[];
      debounceMs: number;
      maxWatchFiles: number;
      gitDir: string | null;
      gitCommonDir: string | null;
    },
  ): void {
    const existing = this.handles.get(projectId);
    if (existing && existing.projectPath === projectPath) {
      return;
    }
    void this.unwatch(projectId);

    if (!fs.existsSync(projectPath)) return;

    const handle: ProjectWatchHandle = {
      projectPath,
      workspaceWatcher: null as unknown as FSWatcher,
      gitWatcher: null,
      debounceTimer: null,
      watchedCount: 0,
      degraded: false,
    };

    const scheduleTrigger = () => {
      if (handle.degraded) return;
      if (handle.debounceTimer) clearTimeout(handle.debounceTimer);
      handle.debounceTimer = setTimeout(() => {
        handle.debounceTimer = null;
        this.callbacks.onChange(projectId);
      }, options.debounceMs);
    };

    const ignoresWithGit = options.ignores.includes('.git')
      ? options.ignores
      : ['.git', ...options.ignores];

    const workspaceWatcher = chokidar.watch(projectPath, {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      ignored: (targetPath: string) => {
        if (targetPath === projectPath) return false;
        if (isSubpath(DATA_DIR, targetPath)) return true;
        const base = path.basename(targetPath);
        if (base.endsWith('.db-wal') || base.endsWith('.db-shm') || base.endsWith('.db-journal')) {
          return true;
        }
        return matchesIgnore(base, ignoresWithGit);
      },
    });

    workspaceWatcher.on('all', (_eventName, _filePath) => {
      scheduleTrigger();
    });

    workspaceWatcher.on('add', () => {
      handle.watchedCount++;
      if (handle.watchedCount > options.maxWatchFiles && !handle.degraded) {
        handle.degraded = true;
        handle.degradedReason = `文件数超过上限 (${options.maxWatchFiles})，已降级为纯巡检`;
        void workspaceWatcher.close();
        if (handle.gitWatcher) void handle.gitWatcher.close();
        this.callbacks.onDegraded(projectId, handle.degradedReason);
      }
    });

    workspaceWatcher.on('ready', () => {
      const watched = workspaceWatcher.getWatched();
      let count = 0;
      for (const files of Object.values(watched)) {
        count += files.length;
      }
      handle.watchedCount = count;
      if (count > options.maxWatchFiles && !handle.degraded) {
        handle.degraded = true;
        handle.degradedReason = `文件数超过上限 (${options.maxWatchFiles})，已降级为纯巡检`;
        void workspaceWatcher.close();
        if (handle.gitWatcher) void handle.gitWatcher.close();
        this.callbacks.onDegraded(projectId, handle.degradedReason);
      }
    });

    workspaceWatcher.on('error', () => {
      // Ignore transient watcher errors; poller will reconcile
    });

    handle.workspaceWatcher = workspaceWatcher;

    // Separate lightweight watcher for git metadata (no globs, chokidar v4 compatible)
    if (options.gitDir && fs.existsSync(options.gitDir)) {
      const gitTargets = new Set<string>();
      for (const dir of [options.gitDir, options.gitCommonDir].filter(Boolean) as string[]) {
        for (const item of ['HEAD', 'index', 'packed-refs', 'refs']) {
          const full = path.join(dir, item);
          if (fs.existsSync(full)) {
            gitTargets.add(full);
          }
        }
      }
      if (gitTargets.size > 0) {
        const gitWatcher = chokidar.watch([...gitTargets], {
          ignoreInitial: true,
          persistent: true,
          followSymlinks: false,
        });
        gitWatcher.on('all', () => {
          scheduleTrigger();
        });
        gitWatcher.on('error', () => {
          // ignore
        });
        handle.gitWatcher = gitWatcher;
      }
    }

    this.handles.set(projectId, handle);
  }

  async unwatch(projectId: string): Promise<void> {
    const handle = this.handles.get(projectId);
    if (!handle) return;
    if (handle.debounceTimer) clearTimeout(handle.debounceTimer);
    this.handles.delete(projectId);
    await Promise.allSettled([
      handle.workspaceWatcher.close(),
      handle.gitWatcher ? handle.gitWatcher.close() : Promise.resolve(),
    ]);
  }

  async unwatchAll(): Promise<void> {
    await Promise.allSettled([...this.handles.keys()].map((id) => this.unwatch(id)));
  }

  getDegradedMap(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [id, handle] of this.handles.entries()) {
      if (handle.degraded && handle.degradedReason) {
        result[id] = handle.degradedReason;
      }
    }
    return result;
  }

  isDegraded(projectId: string): boolean {
    return this.handles.get(projectId)?.degraded ?? false;
  }
}

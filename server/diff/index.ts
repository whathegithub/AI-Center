import crypto from 'node:crypto';
import type {
  ChangelogSnapshot,
  EventType,
  FileTreeSnapshot,
  GitCommitInfo,
  GitSnapshot,
  ManifestSnapshot,
  ProjectMapSnapshot,
} from '../types.js';
import { isAncestor } from '../collectors/git.js';

export interface CandidateEvent {
  type: EventType;
  dedupeKey: string;
  occurredAt: number;
  detectedAt: number;
  backfill: boolean;
  title: string;
  payload: Record<string, unknown>;
}

function makeCommitEvent(c: GitCommitInfo, detectedAt: number, backfill: boolean): CandidateEvent {
  return {
    type: 'commit',
    dedupeKey: `commit:${c.hash}`,
    occurredAt: c.date || detectedAt,
    detectedAt,
    backfill,
    title: c.subject || c.hash.slice(0, 7),
    payload: {
      hash: c.hash,
      author: c.author,
      date: c.date,
      subject: c.subject,
      filesChanged: c.filesChanged,
      insertions: c.insertions,
      deletions: c.deletions,
      files: c.files,
    },
  };
}

export function buildBaselineGitEvents(next: GitSnapshot, now: number): CandidateEvent[] {
  if (!next.isRepo || !next.recentCommits?.length) return [];
  const events: CandidateEvent[] = next.recentCommits.map((c) => makeCommitEvent(c, now, true));
  if (next.overflowCommits && next.overflowCommits > 0) {
    const oldest = next.recentCommits[next.recentCommits.length - 1];
    events.push({
      type: 'commit',
      dedupeKey: `commit:overflow:baseline:${oldest?.hash ?? now}`,
      occurredAt: (oldest?.date ?? now) - 1,
      detectedAt: now,
      backfill: true,
      title: `另有 ${next.overflowCommits} 个更早的提交`,
      payload: { overflow: next.overflowCommits },
    });
  }
  return events;
}

export async function diffGitSnapshots(
  projectPath: string,
  prev: GitSnapshot,
  next: GitSnapshot,
  now: number,
): Promise<CandidateEvent[]> {
  if (!prev.isRepo || !next.isRepo) return [];
  const events: CandidateEvent[] = [];
  const snap = String(now);

  const branchChanged = prev.branch !== next.branch;

  if (branchChanged && next.branch) {
    events.push({
      type: 'branch_switch',
      dedupeKey: `branch:${prev.branch ?? ''}:${next.branch}:${next.head ?? ''}:${snap}`,
      occurredAt: now,
      detectedAt: now,
      backfill: false,
      title: `切换分支：${prev.branch ?? '(none)'} → ${next.branch}`,
      payload: { from: prev.branch, to: next.branch, head: next.head },
    });
  }

  // Commits on the same branch (or newly advanced commits on a previously-seen branch)
  if (next.recentCommits && next.recentCommits.length > 0) {
    for (const c of next.recentCommits) {
      events.push(makeCommitEvent(c, now, false));
    }
    if (next.overflowCommits && next.overflowCommits > 0) {
      events.push({
        type: 'commit',
        dedupeKey: `commit:overflow:${next.head ?? ''}:${snap}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `另有 ${next.overflowCommits} 个提交`,
        payload: { overflow: next.overflowCommits, head: next.head },
      });
    }
  } else if (!branchChanged && prev.head && next.head && prev.head !== next.head) {
    // Same branch, HEAD changed, and no linear recentCommits => check for reset/rebase
    const ancestor = await isAncestor(projectPath, prev.head, next.head);
    if (!ancestor) {
      events.push({
        type: 'head_reset',
        dedupeKey: `head_reset:${prev.head}:${next.head}:${snap}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `HEAD 重置/变基：${prev.head.slice(0, 7)} → ${next.head.slice(0, 7)}`,
        payload: { branch: next.branch, old: prev.head, new: next.head },
      });
    }
  }

  // Worktree changes
  if (prev.worktree.hash !== next.worktree.hash) {
    const parts: string[] = [];
    if (next.worktree.added.length) parts.push(`新增 ${next.worktree.added.length}`);
    if (next.worktree.modified.length) parts.push(`修改 ${next.worktree.modified.length}`);
    if (next.worktree.deleted.length) parts.push(`删除 ${next.worktree.deleted.length}`);
    const title =
      next.worktree.total === 0
        ? '工作区已清空'
        : `工作区变动（共 ${next.worktree.total} 个文件：${parts.join('，')}）`;
    events.push({
      type: 'worktree_change',
      dedupeKey: `worktree:${next.worktree.hash || 'clean'}:${snap}`,
      occurredAt: now,
      detectedAt: now,
      backfill: false,
      title,
      payload: {
        added: next.worktree.added,
        modified: next.worktree.modified,
        deleted: next.worktree.deleted,
        total: next.worktree.total,
      },
    });
  }

  // New tags
  for (const [tagName, target] of Object.entries(next.tags)) {
    if (prev.tags[tagName] !== target) {
      events.push({
        type: 'tag_added',
        dedupeKey: `tag:${tagName}:${target}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `新增标签 ${tagName}`,
        payload: { name: tagName, target },
      });
    }
  }

  return events;
}

export function diffManifestSnapshots(
  prev: ManifestSnapshot,
  next: ManifestSnapshot,
  now: number,
): CandidateEvent[] {
  const events: CandidateEvent[] = [];
  const snap = String(now);

  const allFiles = new Set([...Object.keys(prev.files), ...Object.keys(next.files)]);
  for (const file of allFiles) {
    const p = prev.files[file];
    const n = next.files[file];
    if (!p || !n) continue;

    if (p.version !== n.version && n.version) {
      events.push({
        type: 'version_change',
        dedupeKey: `version:${file}:${p.version ?? ''}:${n.version}:${snap}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `版本变更（${file}）：${p.version ?? '无'} → ${n.version}`,
        payload: { file, from: p.version, to: n.version },
      });
    }

    const depNames = new Set([...Object.keys(p.deps), ...Object.keys(n.deps)]);
    for (const name of depNames) {
      const pd = p.deps[name];
      const nd = n.deps[name];
      if (!pd && nd) {
        events.push({
          type: 'dep_added',
          dedupeKey: `dep:${file}:${name}::${nd.version}:${snap}`,
          occurredAt: now,
          detectedAt: now,
          backfill: false,
          title: `新增依赖 ${name} (${nd.version})`,
          payload: { file, name, from: null, to: nd.version, scope: nd.scope },
        });
      } else if (pd && !nd) {
        events.push({
          type: 'dep_removed',
          dedupeKey: `dep:${file}:${name}:${pd.version}::${snap}`,
          occurredAt: now,
          detectedAt: now,
          backfill: false,
          title: `移除依赖 ${name} (${pd.version})`,
          payload: { file, name, from: pd.version, to: null, scope: pd.scope },
        });
      } else if (pd && nd && pd.version !== nd.version) {
        events.push({
          type: 'dep_changed',
          dedupeKey: `dep:${file}:${name}:${pd.version}:${nd.version}:${snap}`,
          occurredAt: now,
          detectedAt: now,
          backfill: false,
          title: `更新依赖 ${name}：${pd.version} → ${nd.version}`,
          payload: { file, name, from: pd.version, to: nd.version, scope: nd.scope },
        });
      }
    }
  }

  for (const [lockFile, hash] of Object.entries(next.locks)) {
    if (prev.locks[lockFile] && prev.locks[lockFile] !== hash) {
      events.push({
        type: 'lockfile_changed',
        dedupeKey: `lock:${lockFile}:${hash}:${snap}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `锁文件更新：${lockFile}`,
        payload: { file: lockFile, hash },
      });
    }
  }

  return events;
}

export function diffChangelogSnapshots(
  prev: ChangelogSnapshot,
  next: ChangelogSnapshot,
  now: number,
): CandidateEvent[] {
  const events: CandidateEvent[] = [];
  const snap = String(now);
  for (const [file, hash] of Object.entries(next.files)) {
    if (prev.files[file] && prev.files[file] !== hash) {
      events.push({
        type: 'changelog_updated',
        dedupeKey: `changelog:${file}:${hash}:${snap}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `更新了 ${file}`,
        payload: { file, hash },
      });
    }
  }
  return events;
}

export function diffFileTreeSnapshots(
  prev: FileTreeSnapshot,
  next: FileTreeSnapshot,
  now: number,
): CandidateEvent[] {
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const [rel, entry] of Object.entries(next.entries)) {
    const p = prev.entries[rel];
    if (!p) {
      added.push(rel);
    } else if (p.size !== entry.size || p.mtimeMs !== entry.mtimeMs) {
      // If both have content hashes and they match, skip false positive
      if (p.hash && entry.hash && p.hash === entry.hash) continue;
      modified.push(rel);
    }
  }
  for (const rel of Object.keys(prev.entries)) {
    if (!next.entries[rel]) {
      deleted.push(rel);
    }
  }

  const total = added.length + modified.length + deleted.length;
  if (total === 0) return [];

  const sig = [...added.map((f) => `+${f}`), ...modified.map((f) => `~${f}`), ...deleted.map((f) => `-${f}`)]
    .sort()
    .join('\n');
  const setHash = crypto.createHash('sha256').update(sig).digest('hex').slice(0, 16);
  const parts: string[] = [];
  if (added.length) parts.push(`新增 ${added.length}`);
  if (modified.length) parts.push(`修改 ${modified.length}`);
  if (deleted.length) parts.push(`删除 ${deleted.length}`);

  return [
    {
      type: 'file_change',
      dedupeKey: `file:${setHash}:${now}`,
      occurredAt: now,
      detectedAt: now,
      backfill: false,
      title: `文件变动（共 ${total} 个文件：${parts.join('，')}）`,
      payload: {
        added: added.slice(0, 50),
        modified: modified.slice(0, 50),
        deleted: deleted.slice(0, 50),
        total,
      },
    },
  ];
}

export function diffProjectMapSnapshots(
  prev: ProjectMapSnapshot,
  next: ProjectMapSnapshot,
  now: number,
): CandidateEvent[] {
  if (!next.exists || !next.hash) return [];
  if (prev.exists && prev.hash === next.hash) return [];

  const file = next.file ?? 'PROJECT_MAP.md';
  if (!prev.exists) {
    const modHint = next.counts.total > 0 ? `，共 ${next.counts.total} 个模块` : '';
    return [
      {
        type: 'project_map_updated',
        dedupeKey: `project_map:created:${next.hash}`,
        occurredAt: now,
        detectedAt: now,
        backfill: false,
        title: `建立项目地图（${file}${modHint}）`,
        payload: {
          file,
          hash: next.hash,
          action: 'created',
          progress: next.progress,
          focus: next.focus,
          counts: next.counts,
        },
      },
    ];
  }

  const prevByName = new Map(
    prev.modules.map((m) => [m.name.trim().toLowerCase(), m] as const),
  );
  const completed: string[] = [];
  const started: string[] = [];
  const blocked: string[] = [];
  const added: string[] = [];

  for (const mod of next.modules) {
    const old = prevByName.get(mod.name.trim().toLowerCase());
    if (!old) {
      added.push(mod.name);
      if (mod.status === 'done') completed.push(mod.name);
      else if (mod.status === 'blocked') blocked.push(mod.name);
    } else if (old.status !== mod.status) {
      if (mod.status === 'done') completed.push(mod.name);
      else if (mod.status === 'blocked') blocked.push(mod.name);
      else if (mod.status === 'in_progress') started.push(mod.name);
    }
  }

  const focusChanged = Boolean(next.focus && next.focus !== prev.focus);
  const summaryParts: string[] = [];
  if (completed.length > 0) summaryParts.push(`完成「${completed.slice(0, 2).join('、')}」`);
  if (blocked.length > 0) summaryParts.push(`新增卡点「${blocked.slice(0, 2).join('、')}」`);
  if (started.length > 0) summaryParts.push(`推进「${started.slice(0, 2).join('、')}」`);
  if (completed.length === 0 && blocked.length === 0 && started.length === 0 && added.length > 0) {
    summaryParts.push(`新增模块「${added.slice(0, 2).join('、')}」`);
  }
  if (focusChanged && next.focus) {
    summaryParts.push(`聚焦：${next.focus.slice(0, 40)}`);
  }

  const title =
    summaryParts.length > 0
      ? `项目地图更新：${summaryParts.join('；')}`
      : `更新了项目地图（${file}）`;

  return [
    {
      type: 'project_map_updated',
      dedupeKey: `project_map:${next.hash}:${now}`,
      occurredAt: now,
      detectedAt: now,
      backfill: false,
      title,
      payload: {
        file,
        hash: next.hash,
        action: 'updated',
        completed,
        started,
        blocked,
        added,
        focus: next.focus,
        prevProgress: prev.progress,
        progress: next.progress,
        counts: next.counts,
      },
    },
  ];
}

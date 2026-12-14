import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitCommitInfo, GitSnapshot } from '../types.js';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const MAX_COMMITS_PER_DIFF = 50;
const MAX_WORKTREE_LIST = 50;

async function runGit(projectPath: string, args: string[]): Promise<{ stdout: string; ok: boolean }> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', projectPath, '--no-optional-locks', ...args],
      {
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    return { stdout, ok: true };
  } catch {
    return { stdout: '', ok: false };
  }
}

export async function isAncestor(projectPath: string, oldHash: string, newHash: string): Promise<boolean> {
  const res = await runGit(projectPath, ['merge-base', '--is-ancestor', oldHash, newHash]);
  return res.ok;
}

function parseGitLogNumstat(stdout: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = [];
  const blocks = stdout.split('\x1e').filter((b) => b.trim().length > 0);

  for (const block of blocks) {
    const lines = block.replace(/^\n+/, '').split('\n');
    const header = lines[0] ?? '';
    const parts = header.split('\x1f');
    if (parts.length < 4) continue;
    const [hash, author, timestampSec, subject] = parts;
    let filesChanged = 0;
    let insertions = 0;
    let deletions = 0;
    const files: string[] = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]?.trim();
      if (!line) continue;
      const cols = line.split('\t');
      if (cols.length >= 3) {
        filesChanged++;
        const ins = cols[0] === '-' ? 0 : Number.parseInt(cols[0] ?? '0', 10) || 0;
        const del = cols[1] === '-' ? 0 : Number.parseInt(cols[1] ?? '0', 10) || 0;
        insertions += ins;
        deletions += del;
        if (files.length < 50 && cols[2]) {
          files.push(cols[2]);
        }
      }
    }

    commits.push({
      hash: hash.trim(),
      author: author.trim(),
      date: (Number.parseInt(timestampSec, 10) || 0) * 1000,
      subject: subject.trim(),
      filesChanged,
      insertions,
      deletions,
      files,
    });
  }

  return commits;
}

export async function fetchGitCommits(
  projectPath: string,
  rangeOrLimit: { range?: string; limit: number },
): Promise<{ commits: GitCommitInfo[]; overflow: number }> {
  const args = [
    'log',
    `--max-count=${rangeOrLimit.limit + 1}`,
    '--format=%x1e%H%x1f%an%x1f%at%x1f%s',
    '--numstat',
  ];
  if (rangeOrLimit.range) {
    args.push(rangeOrLimit.range);
  }
  const res = await runGit(projectPath, args);
  if (!res.ok || !res.stdout.trim()) {
    return { commits: [], overflow: 0 };
  }
  const all = parseGitLogNumstat(res.stdout);
  if (all.length > rangeOrLimit.limit) {
    let overflow = all.length - rangeOrLimit.limit;
    if (rangeOrLimit.range) {
      const countRes = await runGit(projectPath, ['rev-list', '--count', rangeOrLimit.range]);
      const total = Number.parseInt(countRes.stdout.trim(), 10);
      if (!Number.isNaN(total) && total > rangeOrLimit.limit) {
        overflow = total - rangeOrLimit.limit;
      }
    }
    return { commits: all.slice(0, rangeOrLimit.limit), overflow };
  }
  return { commits: all, overflow: 0 };
}

export async function collectGitSnapshot(
  projectPath: string,
  prevSnapshot?: GitSnapshot,
  options?: { isBaseline?: boolean; backfillLimit?: number },
): Promise<GitSnapshot> {
  const dotGitPath = path.join(projectPath, '.git');
  if (!fs.existsSync(dotGitPath)) {
    return {
      isRepo: false,
      gitDir: null,
      gitCommonDir: null,
      branch: null,
      detached: false,
      unborn: false,
      head: null,
      branchTips: {},
      worktree: { added: [], modified: [], deleted: [], total: 0, hash: '' },
      tags: {},
    };
  }

  const revRes = await runGit(projectPath, ['rev-parse', '--git-dir', '--git-common-dir']);
  if (!revRes.ok) {
    return {
      isRepo: false,
      gitDir: null,
      gitCommonDir: null,
      branch: null,
      detached: false,
      unborn: false,
      head: null,
      branchTips: {},
      worktree: { added: [], modified: [], deleted: [], total: 0, hash: '' },
      tags: {},
    };
  }

  const revLines = revRes.stdout.trim().split('\n');
  const gitDir = revLines[0] ? path.resolve(projectPath, revLines[0].trim()) : null;
  const gitCommonDir = revLines[1] ? path.resolve(projectPath, revLines[1].trim()) : gitDir;

  const statusRes = await runGit(projectPath, ['status', '--porcelain=v2', '--branch']);
  let head: string | null = null;
  let branch: string | null = null;
  let detached = false;
  let unborn = false;
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  const statusSignatureLines: string[] = [];

  for (const line of statusRes.stdout.split('\n')) {
    if (!line) continue;
    if (line.startsWith('# branch.oid ')) {
      const val = line.slice('# branch.oid '.length).trim();
      if (val === '(initial)') {
        unborn = true;
        head = null;
      } else {
        head = val;
      }
    } else if (line.startsWith('# branch.head ')) {
      const val = line.slice('# branch.head '.length).trim();
      if (val === '(detached)') {
        detached = true;
        branch = '(detached)';
      } else {
        branch = val;
      }
    } else if (line.startsWith('? ')) {
      const file = line.slice(2);
      statusSignatureLines.push(`?:${file}`);
      added.push(file);
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ');
      const xy = parts[1] ?? '..';
      const file = line.startsWith('2 ')
        ? (line.split('\t')[0]?.split(' ').slice(9).join(' ') ?? '')
        : parts.slice(8).join(' ');
      statusSignatureLines.push(`${xy}:${file}`);
      if (xy.includes('D')) {
        deleted.push(file);
      } else if (xy.includes('A')) {
        added.push(file);
      } else {
        modified.push(file);
      }
    } else if (line.startsWith('u ')) {
      const parts = line.split(' ');
      const file = parts.slice(10).join(' ');
      statusSignatureLines.push(`u:${file}`);
      modified.push(file);
    }
  }

  statusSignatureLines.sort();
  const total = added.length + modified.length + deleted.length;
  const worktreeHash =
    total === 0
      ? ''
      : crypto.createHash('sha256').update(statusSignatureLines.join('\n')).digest('hex').slice(0, 16);

  // Tags
  const tags: Record<string, string> = {};
  const tagRes = await runGit(projectPath, ['show-ref', '--tags']);
  if (tagRes.ok && tagRes.stdout.trim()) {
    for (const line of tagRes.stdout.trim().split('\n')) {
      const [hash, ref] = line.trim().split(/\s+/);
      if (hash && ref?.startsWith('refs/tags/')) {
        tags[ref.slice('refs/tags/'.length)] = hash;
      }
    }
  }

  const branchTips: Record<string, string> = { ...(prevSnapshot?.branchTips ?? {}) };
  let recentCommits: GitCommitInfo[] | undefined;
  let overflowCommits: number | undefined;

  if (!unborn && head) {
    if (options?.isBaseline) {
      const limit = options.backfillLimit ?? 200;
      const fetched = await fetchGitCommits(projectPath, { limit });
      recentCommits = fetched.commits;
      overflowCommits = fetched.overflow;
    } else if (prevSnapshot?.isRepo) {
      const sameBranch = prevSnapshot.branch === branch;
      if (sameBranch && prevSnapshot.head && prevSnapshot.head !== head) {
        const ancestor = await isAncestor(projectPath, prevSnapshot.head, head);
        if (ancestor) {
          const fetched = await fetchGitCommits(projectPath, {
            range: `${prevSnapshot.head}..${head}`,
            limit: MAX_COMMITS_PER_DIFF,
          });
          recentCommits = fetched.commits;
          overflowCommits = fetched.overflow;
        }
      } else if (sameBranch && !prevSnapshot.head) {
        // Repo just got its first commit(s)
        const fetched = await fetchGitCommits(projectPath, { limit: MAX_COMMITS_PER_DIFF });
        recentCommits = fetched.commits;
        overflowCommits = fetched.overflow;
      } else if (!sameBranch && branch && branchTips[branch] && branchTips[branch] !== head) {
        // Switched to a branch we've seen before; only record genuinely new commits on that branch
        const prevTip = branchTips[branch];
        const ancestor = await isAncestor(projectPath, prevTip, head);
        if (ancestor) {
          const fetched = await fetchGitCommits(projectPath, {
            range: `${prevTip}..${head}`,
            limit: MAX_COMMITS_PER_DIFF,
          });
          recentCommits = fetched.commits;
          overflowCommits = fetched.overflow;
        }
      }
    }

    if (branch && !detached) {
      branchTips[branch] = head;
    }
  }

  return {
    isRepo: true,
    gitDir,
    gitCommonDir,
    branch,
    detached,
    unborn,
    head,
    branchTips,
    worktree: {
      added: added.slice(0, MAX_WORKTREE_LIST),
      modified: modified.slice(0, MAX_WORKTREE_LIST),
      deleted: deleted.slice(0, MAX_WORKTREE_LIST),
      total,
      hash: worktreeHash,
    },
    tags,
    recentCommits,
    overflowCommits,
  };
}

export async function listTrackedExtensions(projectPath: string): Promise<string[]> {
  const res = await runGit(projectPath, ['ls-files']);
  if (!res.ok) return [];
  const counts = new Map<string, number>();
  for (const file of res.stdout.split('\n')) {
    const trimmed = file.trim();
    if (!trimmed) continue;
    const ext = path.extname(trimmed).toLowerCase();
    if (!ext || ext.length > 10) continue;
    if (['.json', '.md', '.txt', '.lock', '.yaml', '.yml', '.toml', '.png', '.jpg', '.svg', '.ico'].includes(ext)) {
      continue;
    }
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([ext]) => ext.slice(1));
}

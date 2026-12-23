import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveProjectRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, '..', '..');
}

export const PROJECT_ROOT = resolveProjectRoot(__dirname);
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 8787);
export const DATA_DIR = process.env.LEDGER_DATA_DIR
  ? path.resolve(process.env.LEDGER_DATA_DIR)
  : path.join(PROJECT_ROOT, 'data');
export const DB_PATH = path.join(DATA_DIR, 'ledger.db');
export const WEB_DIST_DIR = path.join(PROJECT_ROOT, 'dist', 'web');
export const HOME_DIR = os.homedir();

export const DEFAULT_IGNORES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  'vendor',
  'Pods',
  '.turbo',
  '.idea',
  '.DS_Store',
  '*.log',
  '*.db-wal',
  '*.db-shm',
  '*.db-journal',
];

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
}

export const DEFAULT_SETTINGS: AppSettings = {
  pollIntervalSec: 120,
  debounceMs: 1000,
  sessionGapMinutes: 120,
  stalledDays: 14,
  maxWatchFiles: 50000,
  backfillCommits: 200,
  ignores: [...DEFAULT_IGNORES],
  notificationsEnabled: false,
  retentionDays: 0,
  llmSummaryEnabled: false,
  llmApiUrl: '',
  llmModel: '',
  llmApiKey: '',
};

export function normalizeProjectPath(rawPath: string): {
  path: string;
  pathKey: string;
  exists: boolean;
  errorCode?: string;
} {
  const expanded = rawPath.startsWith('~/')
    ? path.join(HOME_DIR, rawPath.slice(2))
    : rawPath === '~'
      ? HOME_DIR
      : rawPath;
  const resolved = path.resolve(expanded.trim());
  let canonical = resolved;
  let exists = false;
  let errorCode: string | undefined;
  try {
    canonical = fs.realpathSync.native(resolved);
    exists = true;
  } catch (err) {
    exists = false;
    errorCode = (err as NodeJS.ErrnoException)?.code;
  }
  const pathKey = process.platform === 'darwin' || process.platform === 'win32'
    ? canonical.toLowerCase()
    : canonical;
  return { path: canonical, pathKey, exists, errorCode };
}

export function isSubpath(parent: string, child: string): boolean {
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
  const normParent = caseInsensitive ? parent.toLowerCase() : parent;
  const normChild = caseInsensitive ? child.toLowerCase() : child;
  const rel = path.relative(normParent, normChild);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

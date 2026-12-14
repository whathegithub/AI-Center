import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, isSubpath } from '../config.js';
import type { FileTreeEntry, FileTreeSnapshot } from '../types.js';

const MAX_DEPTH = 10;
const MAX_FILES = 20_000;

export function matchesIgnore(name: string, ignores: string[]): boolean {
  for (const rule of ignores) {
    if (rule.startsWith('*.')) {
      if (name.endsWith(rule.slice(1))) return true;
    } else if (name === rule) {
      return true;
    }
  }
  return false;
}

export function hashFileContent(fullPath: string): string | undefined {
  try {
    const stat = fs.statSync(fullPath);
    if (stat.size > 10 * 1024 * 1024) {
      return `size:${stat.size}:mtime:${Math.floor(stat.mtimeMs)}`;
    }
    const buf = fs.readFileSync(fullPath);
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

export async function collectFileTreeSnapshot(
  projectPath: string,
  ignores: string[],
  prevSnapshot?: FileTreeSnapshot,
): Promise<FileTreeSnapshot> {
  const entries: Record<string, FileTreeEntry> = {};
  let totalFiles = 0;
  let truncated = false;
  let opsSinceYield = 0;

  async function walk(dir: string, relBase: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || truncated) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const d of dirents) {
      if (truncated) return;
      if (matchesIgnore(d.name, ignores)) continue;
      if (d.isSymbolicLink()) continue;

      const full = path.join(dir, d.name);
      if (isSubpath(DATA_DIR, full)) continue;
      const rel = relBase ? `${relBase}/${d.name}` : d.name;

      opsSinceYield++;
      if (opsSinceYield >= 100) {
        opsSinceYield = 0;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      if (d.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (d.isFile()) {
        totalFiles++;
        if (totalFiles > MAX_FILES) {
          truncated = true;
          return;
        }
        try {
          const stat = fs.statSync(full);
          const entry: FileTreeEntry = {
            size: stat.size,
            mtimeMs: Math.floor(stat.mtimeMs),
          };
          const prev = prevSnapshot?.entries[rel];
          if (prev && (prev.size !== entry.size || prev.mtimeMs !== entry.mtimeMs)) {
            entry.hash = hashFileContent(full);
          } else if (prev?.hash) {
            entry.hash = prev.hash;
          }
          entries[rel] = entry;
        } catch {
          // ignore transient file
        }
      }
    }
  }

  await walk(projectPath, '', 0);
  return { truncated, totalFiles, entries };
}

import fs from 'node:fs';
import path from 'node:path';
import { HOME_DIR, isSubpath, normalizeProjectPath } from '../config.js';
import { MANIFEST_FILES } from '../collectors/manifest.js';
import { matchesIgnore } from '../collectors/filetree.js';

const HOME_SCAN_SKIP = new Set([
  'Library',
  'Applications',
  'Pictures',
  'Music',
  'Movies',
  'Public',
  '.Trash',
  '.cache',
  '.npm',
  '.cargo',
  '.rustup',
  '.local',
  '.pyenv',
  '.nvm',
  '.rbenv',
  '.gradle',
  '.m2',
  '.docker',
  'go',
]);

export interface DiscoveryCandidate {
  path: string;
  name: string;
  isGit: boolean;
  manifests: string[];
  imported: boolean;
}

export function inspectProjectDir(dir: string): { isProject: boolean; isGit: boolean; manifests: string[] } {
  const isGit = fs.existsSync(path.join(dir, '.git'));
  const manifests: string[] = [];
  for (const m of MANIFEST_FILES) {
    if (fs.existsSync(path.join(dir, m))) {
      manifests.push(m);
    }
  }
  return { isProject: isGit || manifests.length > 0, isGit, manifests };
}

export function isPathAllowedForBrowse(targetPath: string, configuredRoots: string[]): boolean {
  const allowedBases = [HOME_DIR, ...configuredRoots];
  return allowedBases.some((base) => isSubpath(base, targetPath));
}

export function listSubdirectories(
  rawPath: string | undefined,
  configuredRoots: string[],
  importedPathKeys: Set<string>,
) {
  const target = rawPath?.trim() ? normalizeProjectPath(rawPath).path : HOME_DIR;
  if (!isPathAllowedForBrowse(target, configuredRoots)) {
    throw new Error('PATH_OUT_OF_BOUNDS');
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    throw new Error('PATH_NOT_FOUND');
  }

  const dirents = fs.readdirSync(target, { withFileTypes: true });
  const entries: Array<{
    name: string;
    path: string;
    isProject: boolean;
    isGit: boolean;
    imported: boolean;
  }> = [];

  for (const d of dirents) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    const full = path.join(target, d.name);
    const norm = normalizeProjectPath(full);
    const info = inspectProjectDir(norm.path);
    entries.push({
      name: d.name,
      path: norm.path,
      isProject: info.isProject,
      isGit: info.isGit,
      imported: importedPathKeys.has(norm.pathKey),
    });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  const parent = path.dirname(target);
  const canGoUp = parent !== target && isPathAllowedForBrowse(parent, configuredRoots);
  const selfInfo = inspectProjectDir(target);

  return {
    currentPath: target,
    parentPath: canGoUp ? parent : null,
    isProject: selfInfo.isProject,
    imported: importedPathKeys.has(normalizeProjectPath(target).pathKey),
    entries,
  };
}

export function scanForProjects(
  rawRoot: string,
  depth: number,
  options: {
    mode: 'container' | 'home';
    ignores: string[];
    importedPathKeys: Set<string>;
    maxResults?: number;
    signal?: AbortSignal;
  },
): { rootPath: string; candidates: DiscoveryCandidate[]; truncated: boolean } {
  const rootNorm = normalizeProjectPath(options.mode === 'home' ? HOME_DIR : rawRoot);
  if (!rootNorm.exists) {
    throw new Error('PATH_NOT_FOUND');
  }

  const maxDepth = options.mode === 'home' ? Math.min(4, Math.max(1, depth)) : Math.min(2, Math.max(1, depth));
  const maxResults = options.maxResults ?? 500;
  const candidates: DiscoveryCandidate[] = [];
  const seenKeys = new Set<string>();
  let truncated = false;

  function walk(dir: string, currentDepth: number): void {
    if (options.signal?.aborted || truncated) return;
    if (currentDepth > maxDepth) return;

    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const d of dirents) {
      if (options.signal?.aborted || truncated) return;
      if (!d.isDirectory() || d.isSymbolicLink()) continue;
      if (d.name.startsWith('.')) continue;
      if (matchesIgnore(d.name, options.ignores)) continue;
      if (options.mode === 'home' && currentDepth === 1 && HOME_SCAN_SKIP.has(d.name)) continue;

      const full = path.join(dir, d.name);
      const norm = normalizeProjectPath(full);
      if (seenKeys.has(norm.pathKey)) continue;
      seenKeys.add(norm.pathKey);

      const info = inspectProjectDir(norm.path);
      if (info.isProject) {
        candidates.push({
          path: norm.path,
          name: path.basename(norm.path),
          isGit: info.isGit,
          manifests: info.manifests,
          imported: options.importedPathKeys.has(norm.pathKey),
        });
        if (candidates.length >= maxResults) {
          truncated = true;
          return;
        }
        // Do not descend into a matched project directory
        continue;
      }

      if (currentDepth < maxDepth) {
        walk(norm.path, currentDepth + 1);
      }
    }
  }

  walk(rootNorm.path, 1);

  candidates.sort((a, b) => Number(a.imported) - Number(b.imported) || a.name.localeCompare(b.name));
  return { rootPath: rootNorm.path, candidates, truncated };
}

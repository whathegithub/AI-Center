import fs from 'node:fs';
import path from 'node:path';
import type { FileTreeSnapshot, ManifestSnapshot } from '../types.js';
import { listTrackedExtensions } from '../collectors/git.js';

const README_CANDIDATES = ['README.md', 'readme.md', 'README.MD', 'README.txt', 'README'];

export function extractProjectSummary(projectPath: string, manifest?: ManifestSnapshot): string | null {
  for (const name of README_CANDIDATES) {
    const full = path.join(projectPath, name);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, 'utf8');
      const lines = content.split(/\r?\n/);
      let inCodeBlock = false;
      const paragraphLines: string[] = [];

      for (const raw of lines) {
        const line = raw.trim();
        if (line.startsWith('```')) {
          inCodeBlock = !inCodeBlock;
          continue;
        }
        if (inCodeBlock) continue;
        if (!line) {
          if (paragraphLines.length > 0) break;
          continue;
        }
        // Skip markdown headings, images/badges, HTML tags, blockquotes with only links
        if (
          line.startsWith('#') ||
          line.startsWith('![') ||
          line.startsWith('[![') ||
          line.startsWith('<') ||
          line.startsWith('---') ||
          line.startsWith('===')
        ) {
          if (paragraphLines.length > 0) break;
          continue;
        }
        const cleaned = line
          .replace(/^>\s*/, '')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/[`*_~]/g, '')
          .trim();
        if (cleaned) {
          paragraphLines.push(cleaned);
        }
      }

      if (paragraphLines.length > 0) {
        const text = paragraphLines.join(' ').replace(/\s+/g, ' ').trim();
        return text.length > 200 ? `${text.slice(0, 199)}…` : text;
      }
    } catch {
      // ignore
    }
  }

  if (manifest) {
    for (const mf of Object.values(manifest.files)) {
      if (mf.description?.trim()) {
        const text = mf.description.trim();
        return text.length > 200 ? `${text.slice(0, 199)}…` : text;
      }
    }
  }

  return null;
}

export async function detectProjectStack(
  projectPath: string,
  manifest: ManifestSnapshot,
  isGitRepo: boolean,
  fileTree?: FileTreeSnapshot,
): Promise<string[]> {
  const stack = new Set<string>();

  for (const mf of Object.values(manifest.files)) {
    if (mf.kind) stack.add(mf.kind);
  }

  if (isGitRepo) {
    const exts = await listTrackedExtensions(projectPath);
    for (const ext of exts) stack.add(ext);
  } else if (fileTree) {
    const counts = new Map<string, number>();
    for (const rel of Object.keys(fileTree.entries)) {
      const ext = path.extname(rel).toLowerCase();
      if (!ext || ext.length > 10) continue;
      if (['.json', '.md', '.txt', '.lock', '.yaml', '.yml', '.toml', '.png', '.jpg', '.svg'].includes(ext)) {
        continue;
      }
      counts.set(ext, (counts.get(ext) ?? 0) + 1);
    }
    const top = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([ext]) => ext.slice(1));
    for (const ext of top) stack.add(ext);
  }

  return [...stack].slice(0, 6);
}

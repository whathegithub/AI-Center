import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChangelogSnapshot } from '../types.js';

const CANDIDATES = ['CHANGELOG.md', 'changelog.md', 'HISTORY.md'];

export function collectChangelogSnapshot(projectPath: string): ChangelogSnapshot {
  const files: Record<string, string> = {};
  for (const name of CANDIDATES) {
    const full = path.join(projectPath, name);
    if (!fs.existsSync(full)) continue;
    try {
      const buf = fs.readFileSync(full);
      files[name] = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      break;
    } catch {
      // ignore
    }
  }
  return { files };
}

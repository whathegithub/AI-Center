import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ManifestFileSnapshot, ManifestSnapshot } from '../types.js';

export const MANIFEST_FILES = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'composer.json',
  'Gemfile',
] as const;

export const LOCK_FILES = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'poetry.lock',
  'uv.lock',
  'Cargo.lock',
  'go.sum',
] as const;

function sha256File(filePath: string): string | null {
  try {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

function parsePackageJson(content: string): ManifestFileSnapshot {
  const deps: Record<string, { version: string; scope: string }> = {};
  let version: string | null = null;
  let description: string | null = null;
  try {
    const pkg = JSON.parse(content) as Record<string, unknown>;
    if (typeof pkg.version === 'string') version = pkg.version;
    if (typeof pkg.description === 'string') description = pkg.description;
    for (const scope of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const section = pkg[scope];
      if (section && typeof section === 'object') {
        for (const [name, ver] of Object.entries(section as Record<string, unknown>)) {
          if (typeof ver === 'string') {
            deps[name] = { version: ver, scope };
          }
        }
      }
    }
  } catch {
    // ignore invalid json
  }
  return { file: 'package.json', kind: 'Node.js', version, description, deps };
}

function parseComposerJson(content: string): ManifestFileSnapshot {
  const deps: Record<string, { version: string; scope: string }> = {};
  let version: string | null = null;
  let description: string | null = null;
  try {
    const pkg = JSON.parse(content) as Record<string, unknown>;
    if (typeof pkg.version === 'string') version = pkg.version;
    if (typeof pkg.description === 'string') description = pkg.description;
    for (const scope of ['require', 'require-dev']) {
      const section = pkg[scope];
      if (section && typeof section === 'object') {
        for (const [name, ver] of Object.entries(section as Record<string, unknown>)) {
          if (typeof ver === 'string') {
            deps[name] = { version: ver, scope };
          }
        }
      }
    }
  } catch {
    // ignore
  }
  return { file: 'composer.json', kind: 'PHP', version, description, deps };
}

function parseRequirementsTxt(content: string): ManifestFileSnapshot {
  const deps: Record<string, { version: string; scope: string }> = {};
  for (const rawLine of content.split('\n')) {
    const line = rawLine.split('#')[0]?.trim();
    if (!line || line.startsWith('-')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(.*)$/);
    if (match) {
      deps[match[1]] = { version: match[2].trim() || '*', scope: 'dependencies' };
    }
  }
  return { file: 'requirements.txt', kind: 'Python', version: null, description: null, deps };
}

function parsePyprojectToml(content: string): ManifestFileSnapshot {
  const deps: Record<string, { version: string; scope: string }> = {};
  const verMatch = content.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
  const descMatch = content.match(/^\s*description\s*=\s*["']([^"']+)["']/m);

  // PEP 621 dependencies array
  const depArrayMatch = content.match(/dependencies\s*=\s*\[([\s\S]*?)\]/m);
  if (depArrayMatch?.[1]) {
    const items = depArrayMatch[1].matchAll(/["']([^"']+)["']/g);
    for (const item of items) {
      const spec = item[1].trim();
      const m = spec.match(/^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(.*)$/);
      if (m) {
        deps[m[1]] = { version: m[2].trim() || '*', scope: 'dependencies' };
      }
    }
  }

  // Poetry [tool.poetry.dependencies]
  const poetrySec = content.match(/\[tool\.poetry\.dependencies\]([\s\S]*?)(?:\n\[|$)/);
  if (poetrySec?.[1]) {
    for (const line of poetrySec[1].split('\n')) {
      const m = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*["']([^"']+)["']/);
      if (m && m[1] !== 'python') {
        deps[m[1]] = { version: m[2], scope: 'dependencies' };
      }
    }
  }

  return {
    file: 'pyproject.toml',
    kind: 'Python',
    version: verMatch?.[1] ?? null,
    description: descMatch?.[1] ?? null,
    deps,
  };
}

function parseCargoToml(content: string): ManifestFileSnapshot {
  const deps: Record<string, { version: string; scope: string }> = {};
  const pkgSec = content.match(/\[package\]([\s\S]*?)(?:\n\[|$)/)?.[1] ?? content;
  const verMatch = pkgSec.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
  const descMatch = pkgSec.match(/^\s*description\s*=\s*["']([^"']+)["']/m);

  for (const [secName, scope] of [
    ['dependencies', 'dependencies'],
    ['dev-dependencies', 'devDependencies'],
    ['build-dependencies', 'buildDependencies'],
  ] as const) {
    const regex = new RegExp(`\\[${secName}\\]([\\s\\S]*?)(?:\\n\\[|$)`);
    const sec = content.match(regex)?.[1];
    if (!sec) continue;
    for (const line of sec.split('\n')) {
      const simple = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*["']([^"']+)["']/);
      if (simple) {
        deps[simple[1]] = { version: simple[2], scope };
        continue;
      }
      const inline = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*\{[^}]*version\s*=\s*["']([^"']+)["']/);
      if (inline) {
        deps[inline[1]] = { version: inline[2], scope };
      }
    }
  }

  return {
    file: 'Cargo.toml',
    kind: 'Rust',
    version: verMatch?.[1] ?? null,
    description: descMatch?.[1] ?? null,
    deps,
  };
}

function parseGoMod(content: string): ManifestFileSnapshot {
  const deps: Record<string, { version: string; scope: string }> = {};
  const goVer = content.match(/^go\s+([0-9.]+)/m)?.[1] ?? null;
  let inRequire = false;
  for (const rawLine of content.split('\n')) {
    const line = rawLine.split('//')[0]?.trim();
    if (!line) continue;
    if (line.startsWith('require (')) {
      inRequire = true;
      continue;
    }
    if (inRequire && line === ')') {
      inRequire = false;
      continue;
    }
    if (inRequire) {
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        deps[parts[0]] = { version: parts[1], scope: 'dependencies' };
      }
    } else if (line.startsWith('require ')) {
      const parts = line.slice('require '.length).trim().split(/\s+/);
      if (parts.length >= 2) {
        deps[parts[0]] = { version: parts[1], scope: 'dependencies' };
      }
    }
  }
  return { file: 'go.mod', kind: 'Go', version: goVer, description: null, deps };
}

function parseGenericManifest(file: string, kind: string, content: string): ManifestFileSnapshot {
  const verMatch = content.match(/<version>([^<]+)<\/version>/) ?? content.match(/version\s*[=:]\s*["']([^"']+)["']/);
  return {
    file,
    kind,
    version: verMatch?.[1]?.trim() ?? null,
    description: null,
    deps: {},
  };
}

export function collectManifestSnapshot(projectPath: string): ManifestSnapshot {
  const files: Record<string, ManifestFileSnapshot> = {};
  const locks: Record<string, string> = {};

  for (const name of MANIFEST_FILES) {
    const full = path.join(projectPath, name);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, 'utf8');
      switch (name) {
        case 'package.json':
          files[name] = parsePackageJson(content);
          break;
        case 'pyproject.toml':
          files[name] = parsePyprojectToml(content);
          break;
        case 'requirements.txt':
          files[name] = parseRequirementsTxt(content);
          break;
        case 'Cargo.toml':
          files[name] = parseCargoToml(content);
          break;
        case 'go.mod':
          files[name] = parseGoMod(content);
          break;
        case 'composer.json':
          files[name] = parseComposerJson(content);
          break;
        case 'pom.xml':
          files[name] = parseGenericManifest(name, 'Java', content);
          break;
        case 'build.gradle':
          files[name] = parseGenericManifest(name, 'Java/Gradle', content);
          break;
        case 'Gemfile':
          files[name] = parseGenericManifest(name, 'Ruby', content);
          break;
      }
    } catch {
      // unreadable file
    }
  }

  for (const lock of LOCK_FILES) {
    const full = path.join(projectPath, lock);
    if (!fs.existsSync(full)) continue;
    const hash = sha256File(full);
    if (hash) locks[lock] = hash;
  }

  return { files, locks };
}

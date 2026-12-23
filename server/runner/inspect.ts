import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, isSubpath } from '../config.js';

const execFileAsync = promisify(execFile);

const PROJECT_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_COVER_BYTES = 5 * 1024 * 1024; // 5MB
const COVERS_DIR = path.join(DATA_DIR, 'covers');

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

const EXT_TO_MIME: Array<{ ext: string; mime: string }> = [
  { ext: '.png', mime: 'image/png' },
  { ext: '.jpg', mime: 'image/jpeg' },
  { ext: '.webp', mime: 'image/webp' },
];

const HEADLESS_BROWSER_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
];

export interface EnvKeyStatus {
  key: string;
  filled: boolean;
  source: string;
}

export interface ProjectCommand {
  label: string;
  command: string;
}

export interface ExternalPortInfo {
  port: number;
  pid: number;
  command: string;
  url: string;
}

function parseEnvKeysFromFile(filePath: string): Map<string, boolean> {
  const result = new Map<string, boolean>();
  if (!fs.existsSync(filePath)) return result;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 512 * 1024) return result;
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/);

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
      if (!match) continue;
      const key = match[1];
      let val = match[2].trim();

      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1).trim();
      } else {
        const commentIdx = val.indexOf(' #');
        if (commentIdx !== -1) {
          val = val.slice(0, commentIdx).trim();
        }
      }

      // SECURITY: Only record boolean presence, never store or return the value itself.
      result.set(key, val.length > 0);
    }
  } catch {
    // ignore unreadable files
  }
  return result;
}

/**
 * Inspect `.env.example`, `.env.sample`, `.env`, `.env.local` in projectPath.
 * Returns key names and whether a non-empty value is configured in `.env` or `.env.local`.
 * SECURITY: Never returns or logs actual secret values.
 */
export function inspectEnvFiles(projectPath: string): EnvKeyStatus[] {
  if (!fs.existsSync(projectPath)) return [];

  const templateFiles = ['.env.example', '.env.sample'] as const;
  const activeFiles = ['.env', '.env.local'] as const;

  const activeFilled = new Map<string, string>(); // key -> source file where non-empty
  const activeMaps = new Map<string, Map<string, boolean>>();

  for (const fileName of activeFiles) {
    const parsed = parseEnvKeysFromFile(path.join(projectPath, fileName));
    activeMaps.set(fileName, parsed);
    for (const [key, hasValue] of parsed) {
      if (hasValue) {
        activeFilled.set(key, fileName);
      }
    }
  }

  const ordered = new Map<string, EnvKeyStatus>();

  for (const fileName of templateFiles) {
    const parsed = parseEnvKeysFromFile(path.join(projectPath, fileName));
    for (const key of parsed.keys()) {
      if (!ordered.has(key)) {
        const filledSource = activeFilled.get(key);
        ordered.set(key, {
          key,
          filled: Boolean(filledSource),
          source: filledSource ?? fileName,
        });
      }
    }
  }

  for (const fileName of activeFiles) {
    const parsed = activeMaps.get(fileName);
    if (!parsed) continue;
    for (const key of parsed.keys()) {
      if (!ordered.has(key)) {
        const filledSource = activeFilled.get(key);
        ordered.set(key, {
          key,
          filled: Boolean(filledSource),
          source: filledSource ?? fileName,
        });
      }
    }
  }

  return [...ordered.values()];
}

export function detectProjectCommands(projectPath: string): ProjectCommand[] {
  if (!fs.existsSync(projectPath)) return [];

  const commands: ProjectCommand[] = [];
  const seen = new Set<string>();
  const add = (label: string, command: string) => {
    if (!seen.has(command)) {
      seen.add(command);
      commands.push({ label, command });
    }
  };

  const pkgPath = path.join(projectPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      const runner = fs.existsSync(path.join(projectPath, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(projectPath, 'yarn.lock'))
          ? 'yarn'
          : fs.existsSync(path.join(projectPath, 'bun.lockb')) ||
              fs.existsSync(path.join(projectPath, 'bun.lock'))
            ? 'bun'
            : 'npm';

      const formatScript = (name: string) =>
        runner === 'npm'
          ? name === 'start' || name === 'test'
            ? `npm ${name}`
            : `npm run ${name}`
          : `${runner} ${name}`;

      const preferred = [
        'dev',
        'dev:server',
        'dev:web',
        'start',
        'serve',
        'preview',
        'build',
        'test',
        'lint',
        'typecheck',
        'check',
      ];
      for (const name of preferred) {
        if (scripts[name]) {
          add(name, formatScript(name));
        }
      }
    } catch {
      // ignore invalid package.json
    }
  }

  if (fs.existsSync(path.join(projectPath, 'manage.py'))) {
    add('dev', 'python3 manage.py runserver');
    add('test', 'python3 manage.py test');
  } else {
    if (fs.existsSync(path.join(projectPath, 'app.py'))) {
      add('start', 'python3 app.py');
    }
    if (fs.existsSync(path.join(projectPath, 'main.py'))) {
      add('start', 'python3 main.py');
    }
  }

  if (
    fs.existsSync(path.join(projectPath, 'pyproject.toml')) ||
    fs.existsSync(path.join(projectPath, 'pytest.ini'))
  ) {
    add('test', 'pytest');
  }

  if (fs.existsSync(path.join(projectPath, 'Cargo.toml'))) {
    add('run', 'cargo run');
    add('build', 'cargo build');
    add('test', 'cargo test');
    add('check', 'cargo check');
  }

  if (fs.existsSync(path.join(projectPath, 'go.mod'))) {
    add('run', 'go run .');
    add('build', 'go build ./...');
    add('test', 'go test ./...');
  }

  return commands;
}

function normalizeGitRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // SCP-like SSH syntax: git@github.com:org/repo.git
  const scpMatch = trimmed.match(/^[^@\s]+@([a-zA-Z0-9.-]+):(.+)$/);
  if (scpMatch) {
    const host = scpMatch[1];
    const repoPath = scpMatch[2].replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    return repoPath ? `https://${host}/${repoPath}` : null;
  }

  // ssh://git@github.com/org/repo.git
  if (trimmed.startsWith('ssh://')) {
    try {
      const u = new URL(trimmed);
      const repoPath = u.pathname.replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
      return repoPath ? `https://${u.hostname}/${repoPath}` : null;
    } catch {
      return null;
    }
  }

  // http:// or https://
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const u = new URL(trimmed);
      u.username = '';
      u.password = '';
      u.pathname = u.pathname.replace(/\.git$/i, '').replace(/\/+$/, '');
      return u.toString().replace(/\/+$/, '');
    } catch {
      return null;
    }
  }

  return null;
}

export async function detectGitRemoteUrl(projectPath: string): Promise<string | null> {
  if (!fs.existsSync(projectPath)) return null;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', projectPath, '--no-optional-locks', 'remote', 'get-url', 'origin'],
      { timeout: 3000 },
    );
    return normalizeGitRemoteUrl(stdout);
  } catch {
    return null;
  }
}

function canonicalizePath(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export async function detectExternalPorts(projectPath: string): Promise<ExternalPortInfo[]> {
  if (!fs.existsSync(projectPath)) return [];

  const canonicalProject = canonicalizePath(projectPath);

  try {
    const { stdout: listenOut } = await execFileAsync(
      'lsof',
      ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'],
      { timeout: 3000, maxBuffer: 2 * 1024 * 1024 },
    );

    const listeners: Array<{ pid: number; command: string; port: number }> = [];
    let currentPid: number | null = null;
    let currentCmd = '';

    for (const line of listenOut.split(/\r?\n/)) {
      if (!line) continue;
      const prefix = line[0];
      const value = line.slice(1);
      if (prefix === 'p') {
        const pid = Number.parseInt(value, 10);
        currentPid = Number.isFinite(pid) ? pid : null;
        currentCmd = '';
      } else if (prefix === 'c') {
        currentCmd = value;
      } else if (prefix === 'n' && currentPid !== null) {
        const portMatch = value.match(/:(\d+)$/);
        if (portMatch) {
          const port = Number.parseInt(portMatch[1], 10);
          if (port > 0 && port <= 65535) {
            listeners.push({ pid: currentPid, command: currentCmd, port });
          }
        }
      }
    }

    if (listeners.length === 0) return [];

    const uniquePids = [...new Set(listeners.map((l) => l.pid))];
    const { stdout: cwdOut } = await execFileAsync(
      'lsof',
      ['-a', '-p', uniquePids.join(','), '-d', 'cwd', '-Fn'],
      { timeout: 3000, maxBuffer: 2 * 1024 * 1024 },
    );

    const matchingPids = new Set<number>();
    let cwdPid: number | null = null;
    for (const line of cwdOut.split(/\r?\n/)) {
      if (!line) continue;
      const prefix = line[0];
      const value = line.slice(1);
      if (prefix === 'p') {
        const pid = Number.parseInt(value, 10);
        cwdPid = Number.isFinite(pid) ? pid : null;
      } else if (prefix === 'n' && cwdPid !== null && value) {
        const canonicalCwd = canonicalizePath(value);
        if (isSubpath(canonicalProject, canonicalCwd)) {
          matchingPids.add(cwdPid);
        }
      }
    }

    if (matchingPids.size === 0) return [];

    const byPort = new Map<number, ExternalPortInfo>();
    for (const item of listeners) {
      if (!matchingPids.has(item.pid)) continue;
      if (!byPort.has(item.port)) {
        byPort.set(item.port, {
          port: item.port,
          pid: item.pid,
          command: item.command,
          url: `http://127.0.0.1:${item.port}`,
        });
      }
    }

    return [...byPort.values()].sort((a, b) => a.port - b.port);
  } catch {
    return [];
  }
}

function assertValidProjectId(projectId: string): void {
  if (!PROJECT_ID_REGEX.test(projectId)) {
    throw new Error('无效的项目 ID');
  }
}

function sniffImageMime(buf: Buffer): string | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function resolveCoverPath(projectId: string, ext: string): string {
  assertValidProjectId(projectId);
  const full = path.resolve(COVERS_DIR, `${projectId}${ext}`);
  if (!isSubpath(COVERS_DIR, full)) {
    throw new Error('非法的封面路径');
  }
  return full;
}

export function deleteCoverFile(projectId: string): void {
  assertValidProjectId(projectId);
  for (const { ext } of EXT_TO_MIME) {
    const filePath = resolveCoverPath(projectId, ext);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore
      }
    }
  }
}

export function saveCoverBase64(
  projectId: string,
  dataUrlOrBase64: string,
): { filePath: string; mime: string } {
  assertValidProjectId(projectId);

  const trimmed = dataUrlOrBase64.trim();
  if (!trimmed) {
    throw new Error('图片内容不能为空');
  }

  let mime: string | null = null;
  let base64Body = trimmed;

  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    const rawMime = dataUrlMatch[1].toLowerCase().trim();
    mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    base64Body = dataUrlMatch[2].replace(/\s+/g, '');
    if (!MIME_TO_EXT[mime]) {
      throw new Error('仅支持 PNG、JPEG、WebP 格式的封面图片');
    }
  } else if (trimmed.startsWith('data:')) {
    throw new Error('不支持的 Data URL 格式，仅支持 base64 编码的 PNG/JPEG/WebP 图片');
  } else {
    base64Body = trimmed.replace(/\s+/g, '');
  }

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64Body)) {
    throw new Error('无效的 Base64 图片数据');
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    throw new Error('图片数据为空');
  }
  if (buffer.length > MAX_COVER_BYTES) {
    throw new Error('封面图片大小不能超过 5MB');
  }

  const sniffedMime = sniffImageMime(buffer);
  if (!sniffedMime || !MIME_TO_EXT[sniffedMime]) {
    throw new Error('无法识别的图片格式，仅支持 PNG、JPEG、WebP');
  }
  if (mime && mime !== sniffedMime) {
    throw new Error('图片内容与声明的格式不一致，仅支持真实 PNG、JPEG、WebP');
  }
  mime = sniffedMime;

  const ext = MIME_TO_EXT[mime];
  fs.mkdirSync(COVERS_DIR, { recursive: true });
  deleteCoverFile(projectId);

  const filePath = resolveCoverPath(projectId, ext);
  fs.writeFileSync(filePath, buffer);
  return { filePath, mime };
}

export function readCoverFile(projectId: string): { buffer: Buffer; mime: string } | null {
  if (!PROJECT_ID_REGEX.test(projectId)) {
    return null;
  }
  for (const { ext, mime } of EXT_TO_MIME) {
    const filePath = resolveCoverPath(projectId, ext);
    if (fs.existsSync(filePath)) {
      try {
        const buffer = fs.readFileSync(filePath);
        return { buffer, mime };
      } catch {
        return null;
      }
    }
  }
  return null;
}

function validateLocalScreenshotUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '::1') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function findHeadlessBrowser(): string | null {
  for (const candidate of HEADLESS_BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function captureUrlScreenshot(
  projectId: string,
  url: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!PROJECT_ID_REGEX.test(projectId)) {
    return { ok: false, error: '无效的项目 ID' };
  }

  const parsedUrl = validateLocalScreenshotUrl(url);
  if (!parsedUrl) {
    return { ok: false, error: '仅允许截取本地 localhost / 127.0.0.1 的 HTTP(S) 页面' };
  }

  const browserPath = findHeadlessBrowser();
  if (!browserPath) {
    return { ok: false, error: '未检测到本机 Chrome / Chromium / Edge 浏览器，请手动上传或粘贴封面图' };
  }

  fs.mkdirSync(COVERS_DIR, { recursive: true });
  const tmpPath = path.resolve(COVERS_DIR, `${projectId}.tmp-${Date.now()}.png`);
  if (!isSubpath(COVERS_DIR, tmpPath)) {
    return { ok: false, error: '非法的封面路径' };
  }

  try {
    await execFileAsync(
      browserPath,
      [
        '--headless',
        '--disable-gpu',
        '--hide-scrollbars',
        `--screenshot=${tmpPath}`,
        '--window-size=1280,800',
        parsedUrl.toString(),
      ],
      { timeout: 15_000 },
    );

    if (!fs.existsSync(tmpPath)) {
      return { ok: false, error: '截图未生成，请确认本地页面可正常访问' };
    }

    const stat = fs.statSync(tmpPath);
    if (stat.size === 0) {
      fs.unlinkSync(tmpPath);
      return { ok: false, error: '生成的截图文件为空' };
    }
    if (stat.size > MAX_COVER_BYTES) {
      fs.unlinkSync(tmpPath);
      return { ok: false, error: '截图文件超过 5MB 限制' };
    }

    deleteCoverFile(projectId);
    const finalPath = resolveCoverPath(projectId, '.png');
    fs.renameSync(tmpPath, finalPath);
    return { ok: true };
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    const msg = err instanceof Error ? err.message : '截图失败';
    return { ok: false, error: `网页截图失败：${msg}` };
  }
}

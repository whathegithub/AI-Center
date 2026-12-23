import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { SseHub } from '../sse.js';
import type { ProjectRuntimeDTO, ReportedRuntimeDTO } from '../types.js';

const execFileAsync = promisify(execFile);
const MAX_LOG_LINES = 250;
const URL_REGEX = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+(?:\/[^\s"'<>]*)?/i;
// Strip ANSI escape codes for clean browser log display
const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]/g;

export type OpenTarget = 'finder' | 'terminal' | 'cursor' | 'vscode';

export function detectRunCommand(projectPath: string): string | null {
  if (!fs.existsSync(projectPath)) return null;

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

      for (const name of ['dev', 'start', 'serve', 'preview']) {
        if (scripts[name]) {
          return runner === 'npm' && name !== 'start' ? `npm run ${name}` : `${runner} ${name}`;
        }
      }
    } catch {
      // ignore
    }
  }

  if (fs.existsSync(path.join(projectPath, 'manage.py'))) {
    return 'python3 manage.py runserver';
  }
  if (fs.existsSync(path.join(projectPath, 'Cargo.toml'))) {
    return 'cargo run';
  }
  if (fs.existsSync(path.join(projectPath, 'go.mod'))) {
    return 'go run .';
  }
  if (fs.existsSync(path.join(projectPath, 'app.py'))) {
    return 'python3 app.py';
  }
  if (fs.existsSync(path.join(projectPath, 'main.py'))) {
    return 'python3 main.py';
  }

  return null;
}

export async function openProjectIn(projectPath: string, target: OpenTarget): Promise<void> {
  if (!fs.existsSync(projectPath)) {
    throw new Error('项目目录不存在');
  }
  if (process.platform === 'darwin') {
    switch (target) {
      case 'finder':
        await execFileAsync('open', [projectPath]);
        return;
      case 'terminal':
        await execFileAsync('open', ['-a', 'Terminal', projectPath]);
        return;
      case 'cursor':
        await execFileAsync('open', ['-a', 'Cursor', projectPath]);
        return;
      case 'vscode':
        await execFileAsync('open', ['-a', 'Visual Studio Code', projectPath]);
        return;
    }
  }
  throw new Error('当前平台暂不支持该快捷打开方式');
}

export async function pickNativeFolders(): Promise<{ paths: string[]; cancelled: boolean }> {
  if (process.platform !== 'darwin') {
    throw new Error('当前系统暂不支持原生文件夹选择窗口');
  }
  const script = [
    'set chosenFolders to choose folder with prompt "选择要添加到作品展架的项目目录（按住 ⌘ 可多选）" with multiple selections allowed',
    'set output to ""',
    'repeat with f in chosenFolders',
    '  set output to output & POSIX path of f & linefeed',
    'end repeat',
    'return output',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync('osascript', ['-e', script], {
      timeout: 120_000,
    });
    const paths = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((p) => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p));
    return { paths: [...new Set(paths)], cancelled: false };
  } catch (err) {
    const msg = String((err as { stderr?: string; message?: string })?.stderr ?? (err as Error)?.message ?? '');
    if (msg.includes('-128') || msg.toLowerCase().includes('cancel')) {
      return { paths: [], cancelled: true };
    }
    throw new Error(`无法打开系统选择窗口：${msg.trim() || '请检查权限'}`);
  }
}

export function readProjectReadme(projectPath: string): { file: string; content: string } | null {
  for (const name of ['README.md', 'readme.md', 'README.MD', 'README.txt', 'README']) {
    const full = path.join(projectPath, name);
    if (!fs.existsSync(full)) continue;
    try {
      const stat = fs.statSync(full);
      if (stat.size > 512 * 1024) {
        return { file: name, content: fs.readFileSync(full, 'utf8').slice(0, 100_000) };
      }
      return { file: name, content: fs.readFileSync(full, 'utf8') };
    } catch {
      // ignore
    }
  }
  return null;
}

interface RunnerEntry {
  child: ChildProcess | null;
  command: string;
  url: string | null;
  startedAt: number;
  exitCode: number | null;
  logs: Array<{ ts: number; stream: 'stdout' | 'stderr' | 'system'; text: string }>;
}

export class ProcessRunner {
  private entries = new Map<string, RunnerEntry>();
  private externalReports = new Map<string, ReportedRuntimeDTO>();

  constructor(private sse: SseHub) {}

  reportExternalRuntime(
    projectId: string,
    payload: { running: boolean; url?: string | null; command?: string | null },
  ): ReportedRuntimeDTO {
    const report: ReportedRuntimeDTO = {
      running: payload.running,
      url: payload.url ?? null,
      command: payload.command ?? null,
      reportedAt: Date.now(),
    };
    if (payload.running) {
      this.externalReports.set(projectId, report);
    } else {
      this.externalReports.delete(projectId);
    }
    this.sse.broadcast('runner_state', { projectId, runtime: this.getState(projectId), reportedRuntime: report });
    return report;
  }

  getExternalRuntime(projectId: string): ReportedRuntimeDTO | null {
    return this.externalReports.get(projectId) ?? null;
  }

  getState(projectId: string): ProjectRuntimeDTO {
    const entry = this.entries.get(projectId);
    if (!entry) {
      return { running: false, pid: null, command: null, url: null, startedAt: null, exitCode: null };
    }
    return {
      running: entry.child !== null,
      pid: entry.child?.pid ?? null,
      command: entry.command,
      url: entry.url,
      startedAt: entry.startedAt,
      exitCode: entry.exitCode,
    };
  }

  getLogs(projectId: string) {
    const entry = this.entries.get(projectId);
    return {
      runtime: this.getState(projectId),
      logs: entry?.logs ?? [],
    };
  }

  start(projectId: string, projectPath: string, command: string): ProjectRuntimeDTO {
    if (!fs.existsSync(projectPath)) {
      throw new Error('项目目录不存在');
    }
    const existing = this.entries.get(projectId);
    if (existing?.child) {
      return this.getState(projectId);
    }

    const now = Date.now();
    const child = spawn('/bin/sh', ['-lc', command], {
      cwd: projectPath,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0' },
    });

    const entry: RunnerEntry = {
      child,
      command,
      url: null,
      startedAt: now,
      exitCode: null,
      logs: [{ ts: now, stream: 'system', text: `$ ${command}` }],
    };
    this.entries.set(projectId, entry);

    const pushLines = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      const cleaned = chunk.toString('utf8').replace(ANSI_REGEX, '');
      const lines = cleaned.split(/\r?\n/);
      let urlChanged = false;
      for (const line of lines) {
        if (!line.trim()) continue;
        entry.logs.push({ ts: Date.now(), stream, text: line });
        if (entry.logs.length > MAX_LOG_LINES) {
          entry.logs.splice(0, entry.logs.length - MAX_LOG_LINES);
        }
        if (!entry.url) {
          const m = line.match(URL_REGEX);
          if (m) {
            entry.url = m[0].replace('0.0.0.0', '127.0.0.1').replace('[::1]', '127.0.0.1');
            urlChanged = true;
          }
        }
      }
      this.sse.broadcast('runner_log', { projectId, runtime: this.getState(projectId) });
      if (urlChanged) {
        this.sse.broadcast('runner_state', { projectId, runtime: this.getState(projectId) });
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => pushLines('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => pushLines('stderr', chunk));

    child.on('exit', (code) => {
      entry.child = null;
      entry.exitCode = code ?? 0;
      entry.logs.push({
        ts: Date.now(),
        stream: 'system',
        text: `[进程已退出，exit code: ${entry.exitCode}]`,
      });
      this.sse.broadcast('runner_state', { projectId, runtime: this.getState(projectId) });
    });

    child.on('error', (err) => {
      entry.child = null;
      entry.exitCode = -1;
      entry.logs.push({ ts: Date.now(), stream: 'stderr', text: `启动失败: ${err.message}` });
      this.sse.broadcast('runner_state', { projectId, runtime: this.getState(projectId) });
    });

    this.sse.broadcast('runner_state', { projectId, runtime: this.getState(projectId) });
    return this.getState(projectId);
  }

  async stop(projectId: string): Promise<ProjectRuntimeDTO> {
    const entry = this.entries.get(projectId);
    if (!entry?.child || !entry.child.pid) {
      return this.getState(projectId);
    }
    const pid = entry.child.pid;
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (entry.child && entry.child.pid) {
          try {
            process.kill(-entry.child.pid, 'SIGKILL');
          } catch {
            // ignore
          }
        }
        resolve();
      }, 2500);
      entry.child?.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    return this.getState(projectId);
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.entries.keys()].map((id) => this.stop(id)));
  }
}

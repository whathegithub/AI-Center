import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings } from '../config.js';
import { callChatCompletion, isLlmConfigured } from '../llm/client.js';
import { detectRunCommand, readProjectReadme } from '../runner/index.js';
import { detectProjectCommands, inspectEnvFiles, type EnvKeyStatus, type ProjectCommand } from '../runner/inspect.js';

export interface ProjectAnalysis {
  summary: string;
  purpose: string;
  features: string[];
  runCommand: string | null;
  prerequisites: string[];
  quickCommands: ProjectCommand[];
  gotchas: string[];
  nextSteps: string[];
  source: 'llm' | 'heuristic';
  analyzedAt: number;
}

interface PackageJsonShape {
  name?: string;
  description?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface ProjectContext {
  dirName: string;
  topEntries: string[];
  packageJson: PackageJsonShape | null;
  pyprojectToml: string | null;
  cargoToml: string | null;
  goMod: string | null;
  readmeExcerpt: string | null;
  entryFiles: string[];
  detectedRunCommand: string | null;
  detectedCommands: ProjectCommand[];
  envKeys: EnvKeyStatus[];
  hasMcpConfig: boolean;
  hasVenv: boolean;
  hasNodeModules: boolean;
  hasDocker: boolean;
}

const IGNORED_TOP_ENTRIES = new Set([
  '.git',
  'node_modules',
  '.DS_Store',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.idea',
]);

const CANDIDATE_ENTRY_FILES = [
  'src/App.tsx',
  'src/App.jsx',
  'src/main.tsx',
  'src/main.ts',
  'src/index.ts',
  'src/index.js',
  'web/src/App.tsx',
  'web/src/main.tsx',
  'server/index.ts',
  'server/index.js',
  'server/app.ts',
  'index.ts',
  'index.js',
  'index.html',
  'app.py',
  'main.py',
  'manage.py',
  'main.go',
  'cmd/main.go',
  'src/main.rs',
  'src/lib.rs',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
];

function safeReadText(filePath: string, maxChars: number): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    return fs.readFileSync(filePath, 'utf8').slice(0, maxChars);
  } catch {
    return null;
  }
}

function collectProjectContext(projectPath: string): ProjectContext {
  const dirName = path.basename(projectPath) || projectPath;
  const topEntries: string[] = [];

  try {
    if (fs.existsSync(projectPath)) {
      const dirents = fs.readdirSync(projectPath, { withFileTypes: true });
      for (const d of dirents) {
        if (IGNORED_TOP_ENTRIES.has(d.name)) continue;
        topEntries.push(d.isDirectory() ? `${d.name}/` : d.name);
        if (topEntries.length >= 60) break;
      }
      topEntries.sort();
    }
  } catch {
    // ignore
  }

  let packageJson: PackageJsonShape | null = null;
  const rawPkg = safeReadText(path.join(projectPath, 'package.json'), 20_000);
  if (rawPkg) {
    try {
      packageJson = JSON.parse(rawPkg) as PackageJsonShape;
    } catch {
      packageJson = null;
    }
  }

  const pyprojectToml = safeReadText(path.join(projectPath, 'pyproject.toml'), 6000);
  const cargoToml = safeReadText(path.join(projectPath, 'Cargo.toml'), 6000);
  const goMod = safeReadText(path.join(projectPath, 'go.mod'), 4000);

  const readme = readProjectReadme(projectPath);
  const readmeExcerpt = readme ? readme.content.slice(0, 3000) : null;

  const entryFiles: string[] = [];
  for (const rel of CANDIDATE_ENTRY_FILES) {
    if (fs.existsSync(path.join(projectPath, rel))) {
      entryFiles.push(rel);
    }
  }

  const detectedRunCommand = detectRunCommand(projectPath);
  const detectedCommands = detectProjectCommands(projectPath).slice(0, 8);
  const envKeys = inspectEnvFiles(projectPath);
  const hasMcpConfig =
    fs.existsSync(path.join(projectPath, '.mcp.json')) ||
    Boolean(readmeExcerpt && readmeExcerpt.includes('mcpServers'));
  const hasVenv =
    fs.existsSync(path.join(projectPath, '.venv')) ||
    fs.existsSync(path.join(projectPath, 'venv'));
  const hasNodeModules = fs.existsSync(path.join(projectPath, 'node_modules'));
  const hasDocker =
    entryFiles.includes('Dockerfile') ||
    entryFiles.includes('docker-compose.yml') ||
    entryFiles.includes('docker-compose.yaml');

  return {
    dirName,
    topEntries,
    packageJson,
    pyprojectToml,
    cargoToml,
    goMod,
    readmeExcerpt,
    entryFiles,
    detectedRunCommand,
    detectedCommands,
    envKeys,
    hasMcpConfig,
    hasVenv,
    hasNodeModules,
    hasDocker,
  };
}

function extractTomlValue(content: string | null, key: string): string | null {
  if (!content) return null;
  const regex = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"'\\n]+)["']`, 'm');
  const m = content.match(regex);
  return m?.[1]?.trim() || null;
}

function extractReadmeLead(readme: string | null): string | null {
  if (!readme) return null;
  const lines = readme.split(/\r?\n/);
  const paragraphs: string[] = [];
  let current: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    // Skip markdown headings, badges, HTML tags, code fences, and horizontal rules
    if (
      line.startsWith('#') ||
      line.startsWith('![') ||
      line.startsWith('[![') ||
      line.startsWith('<') ||
      line.startsWith('```') ||
      line.startsWith('---') ||
      line.startsWith('===')
    ) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    current.push(line.replace(/^>\s*/, ''));
  }
  if (current.length > 0) {
    paragraphs.push(current.join(' '));
  }

  for (const p of paragraphs) {
    const cleaned = p
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[`*_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 12) {
      return cleaned.length > 140 ? `${cleaned.slice(0, 137)}...` : cleaned;
    }
  }
  return null;
}

function buildHeuristicAnalysis(ctx: ProjectContext): ProjectAnalysis {
  const allDeps = new Set<string>([
    ...Object.keys(ctx.packageJson?.dependencies ?? {}),
    ...Object.keys(ctx.packageJson?.devDependencies ?? {}),
  ]);
  const scripts = ctx.packageJson?.scripts ?? {};
  const hasDir = (name: string) => ctx.topEntries.includes(`${name}/`);

  const stackTags: string[] = [];
  if (allDeps.has('next')) stackTags.push('Next.js');
  else if (allDeps.has('react')) stackTags.push('React');
  else if (allDeps.has('vue')) stackTags.push('Vue');
  else if (allDeps.has('svelte')) stackTags.push('Svelte');

  if (allDeps.has('typescript')) stackTags.push('TypeScript');
  if (allDeps.has('vite')) stackTags.push('Vite');
  if (allDeps.has('tailwindcss') || allDeps.has('@tailwindcss/vite')) stackTags.push('Tailwind CSS');
  if (allDeps.has('fastify')) stackTags.push('Fastify');
  else if (allDeps.has('express')) stackTags.push('Express');
  else if (allDeps.has('hono')) stackTags.push('Hono');
  if (allDeps.has('electron')) stackTags.push('Electron');

  if (ctx.pyprojectToml || ctx.entryFiles.some((f) => f.endsWith('.py'))) {
    stackTags.push('Python');
    if (ctx.pyprojectToml?.toLowerCase().includes('fastapi')) stackTags.push('FastAPI');
    else if (ctx.pyprojectToml?.toLowerCase().includes('django') || ctx.entryFiles.includes('manage.py')) {
      stackTags.push('Django');
    } else if (ctx.pyprojectToml?.toLowerCase().includes('flask')) {
      stackTags.push('Flask');
    }
  }
  if (ctx.cargoToml) stackTags.push('Rust');
  if (ctx.goMod) stackTags.push('Go');

  const uniqueStack = [...new Set(stackTags)].slice(0, 4);

  // Build concise Chinese summary
  const manifestDesc =
    ctx.packageJson?.description?.trim() ||
    extractTomlValue(ctx.pyprojectToml, 'description') ||
    extractTomlValue(ctx.cargoToml, 'description');
  const readmeLead = extractReadmeLead(ctx.readmeExcerpt);
  const projectLabel = ctx.packageJson?.name || extractTomlValue(ctx.cargoToml, 'name') || ctx.dirName;

  let summary: string;
  if (manifestDesc && manifestDesc.length >= 6) {
    summary = uniqueStack.length > 0
      ? `${manifestDesc}（基于 ${uniqueStack.join(' + ')}）`
      : manifestDesc;
  } else if (readmeLead) {
    summary = readmeLead;
  } else if (uniqueStack.length > 0) {
    const kind =
      hasDir('server') && (hasDir('web') || hasDir('client') || hasDir('src'))
        ? '全栈应用项目'
        : allDeps.has('react') || allDeps.has('vue') || allDeps.has('next') || ctx.entryFiles.includes('index.html')
          ? '前端 Web 应用'
          : allDeps.has('fastify') || allDeps.has('express') || allDeps.has('hono')
            ? '后端服务项目'
            : '软件开发项目';
    summary = `${projectLabel} 是一个基于 ${uniqueStack.join(' + ')} 构建的${kind}。`;
  } else {
    summary = `${projectLabel} 本地代码项目，包含 ${ctx.topEntries.length} 个顶层目录/文件。`;
  }
  if (summary.length > 160) {
    summary = `${summary.slice(0, 157)}...`;
  }

  // Infer 3-5 concrete feature bullets
  const features: string[] = [];
  const pushFeature = (text: string) => {
    if (features.length < 5 && !features.includes(text)) {
      features.push(text);
    }
  };

  if (hasDir('server') && (hasDir('web') || hasDir('client'))) {
    pushFeature('前后端分离架构：同时包含服务端（server）与 Web 前端界面模块');
  } else if (allDeps.has('react') || allDeps.has('vue') || allDeps.has('next') || allDeps.has('svelte')) {
    const uiTech = [
      allDeps.has('next') ? 'Next.js' : allDeps.has('react') ? 'React' : allDeps.has('vue') ? 'Vue' : 'Svelte',
      allDeps.has('vite') ? 'Vite' : null,
      allDeps.has('tailwindcss') || allDeps.has('@tailwindcss/vite') ? 'Tailwind CSS' : null,
    ].filter(Boolean);
    pushFeature(`现代化前端界面：采用 ${uiTech.join(' + ')} 构建交互式页面`);
  }

  if (allDeps.has('fastify') || allDeps.has('express') || allDeps.has('hono')) {
    const srv = allDeps.has('fastify') ? 'Fastify' : allDeps.has('express') ? 'Express' : 'Hono';
    pushFeature(`本地 HTTP API 服务：基于 ${srv} 提供接口与路由能力`);
  } else if (ctx.pyprojectToml?.toLowerCase().includes('fastapi')) {
    pushFeature('Python Web 服务：基于 FastAPI 提供高性能接口能力');
  } else if (ctx.entryFiles.includes('manage.py')) {
    pushFeature('Django Web 框架：内置站点管理与数据模型支持');
  }

  if (allDeps.has('better-sqlite3') || allDeps.has('sqlite3') || allDeps.has('prisma') || allDeps.has('drizzle-orm')) {
    pushFeature('本地数据持久化：集成数据库存储与结构化查询能力');
  }

  if (allDeps.has('chokidar')) {
    pushFeature('文件系统监听：支持实时捕获本地目录与文件变更');
  }

  if (allDeps.has('openai') || allDeps.has('@anthropic-ai/sdk') || allDeps.has('@google/genai') || ctx.pyprojectToml?.toLowerCase().includes('openai')) {
    pushFeature('AI 模型集成：内置大模型 SDK 调用与智能处理能力');
  }

  if (allDeps.has('zod')) {
    pushFeature('强类型校验：结合 Zod 实现请求参数与配置数据结构校验');
  }

  if (ctx.cargoToml) {
    pushFeature('Rust 原生构建：通过 Cargo 管理依赖并编译为高性能二进制程序');
  }
  if (ctx.goMod) {
    pushFeature('Go 模块工程：通过 go.mod 管理依赖，支持快速编译与并发处理');
  }

  if (ctx.entryFiles.includes('Dockerfile') || ctx.entryFiles.includes('docker-compose.yml') || ctx.entryFiles.includes('docker-compose.yaml')) {
    pushFeature('容器化部署支持：包含 Docker 配置，便于一键构建与运行');
  }

  const scriptNames = Object.keys(scripts);
  if (scriptNames.length > 0) {
    const highlighted = ['dev', 'start', 'build', 'test', 'lint'].filter((k) => Boolean(scripts[k]));
    if (highlighted.length > 0) {
      pushFeature(`标准化开发脚本：内置 ${highlighted.join(' / ')} 等常用任务命令`);
    }
  }

  if (ctx.entryFiles.length > 0 && features.length < 3) {
    pushFeature(`核心入口清晰：主要入口文件包括 ${ctx.entryFiles.slice(0, 3).join('、')}`);
  }

  if (ctx.readmeExcerpt && features.length < 3) {
    pushFeature('包含项目 README 文档，便于快速了解背景与使用方式');
  }

  if (ctx.detectedRunCommand && features.length < 3) {
    pushFeature(`支持本地快速启动：推荐命令 \`${ctx.detectedRunCommand}\``);
  }

  if (features.length < 3) {
    pushFeature(`顶层结构包含 ${ctx.topEntries.slice(0, 4).join('、') || '基础项目文件'}`);
  }

  const prerequisites: string[] = [];
  if (ctx.packageJson && !ctx.hasNodeModules) {
    prerequisites.push('尚未检测到 node_modules，首次运行前需执行依赖安装（npm/pnpm/yarn install）');
  }
  if ((ctx.pyprojectToml || ctx.entryFiles.some((f) => f.endsWith('.py'))) && !ctx.hasVenv) {
    prerequisites.push('未检测到 .venv/venv 虚拟环境，运行前请确认 Python 依赖已安装');
  }
  const missingEnvKeys = ctx.envKeys.filter((k) => !k.filled).map((k) => k.key);
  if (missingEnvKeys.length > 0) {
    const shown = missingEnvKeys.slice(0, 4).join('、');
    const extra = missingEnvKeys.length > 4 ? ` 等 ${missingEnvKeys.length} 项` : '';
    prerequisites.push(`需配置环境变量：${shown}${extra}`);
  }
  if (ctx.hasDocker) {
    prerequisites.push('项目包含 Docker 配置，如需容器化运行请先启动 Docker Desktop');
  }
  if (ctx.hasMcpConfig) {
    prerequisites.push('该项目提供 MCP 服务配置，接入前请在客户端粘贴对应 mcpServers 片段');
  }

  const gotchas: string[] = [];
  if (hasDir('server') && (hasDir('web') || hasDir('client')) && scripts['dev:server'] && scripts['dev:web']) {
    gotchas.push('开发模式需要同时启动前后端两个进程（dev:server 与 dev:web）');
  }
  if (missingEnvKeys.length > 0) {
    gotchas.push('本地 .env 仍有未填写键名，直接启动可能导致鉴权或外部服务调用失败');
  }
  if (!ctx.readmeExcerpt) {
    gotchas.push('目录内缺少 README.md，建议在「笔记与待办」中补记启动步骤和踩坑点');
  }

  const nextSteps: string[] = [];
  if (missingEnvKeys.length > 0) {
    nextSteps.push('补齐 .env 中未填写的环境变量键');
  }
  if (ctx.detectedRunCommand) {
    nextSteps.push(`验证启动命令 \`${ctx.detectedRunCommand}\` 是否可正常运行`);
  }
  nextSteps.push('在「笔记与待办」置顶一条当前进展，下次回来 30 秒即可续上');

  const quickCommands: ProjectCommand[] = [...ctx.detectedCommands];
  if (quickCommands.length === 0 && ctx.detectedRunCommand) {
    quickCommands.push({ label: '启动', command: ctx.detectedRunCommand });
  }

  return {
    summary,
    purpose: summary,
    features: features.slice(0, 5),
    runCommand: ctx.detectedRunCommand,
    prerequisites: prerequisites.slice(0, 5),
    quickCommands: quickCommands.slice(0, 6),
    gotchas: gotchas.slice(0, 5),
    nextSteps: nextSteps.slice(0, 4),
    source: 'heuristic',
    analyzedAt: Date.now(),
  };
}

function parseStringArray(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, max);
}

function parseLlmAnalysisJson(rawText: string): {
  summary: string;
  purpose: string;
  features: string[];
  runCommand: string | null;
  prerequisites: string[];
  quickCommands: ProjectCommand[];
  gotchas: string[];
  nextSteps: string[];
} | null {
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim();
  } else {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }

  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const summary =
      (typeof parsed.summary === 'string' && parsed.summary.trim()) ||
      (typeof parsed.purpose === 'string' && parsed.purpose.trim()) ||
      '';
    if (!summary) return null;

    const purpose =
      typeof parsed.purpose === 'string' && parsed.purpose.trim()
        ? parsed.purpose.trim()
        : summary;
    const features = parseStringArray(parsed.features, 6);
    const prerequisites = parseStringArray(parsed.prerequisites, 6);
    const gotchas = parseStringArray(parsed.gotchas, 6);
    const nextSteps = parseStringArray(parsed.nextSteps, 5);

    const rawCmds = Array.isArray(parsed.quickCommands) ? parsed.quickCommands : [];
    const quickCommands: ProjectCommand[] = [];
    for (const item of rawCmds) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const label = typeof rec.label === 'string' ? rec.label.trim() : '';
        const command = typeof rec.command === 'string' ? rec.command.trim() : '';
        if (label && command) quickCommands.push({ label, command });
      }
      if (quickCommands.length >= 8) break;
    }

    const runCommand =
      typeof parsed.runCommand === 'string' && parsed.runCommand.trim().length > 0
        ? parsed.runCommand.trim()
        : null;

    return {
      summary,
      purpose,
      features,
      runCommand,
      prerequisites,
      quickCommands,
      gotchas,
      nextSteps,
    };
  } catch {
    return null;
  }
}

async function callLlmAnalyzer(
  ctx: ProjectContext,
  settings: AppSettings,
): Promise<ProjectAnalysis | null> {
  if (!isLlmConfigured(settings)) {
    return null;
  }

  const missingKeys = ctx.envKeys.filter((k) => !k.filled).map((k) => k.key);
  const promptParts: string[] = [
    `项目目录名：${ctx.dirName}`,
    `顶层目录与文件：${ctx.topEntries.join(', ') || '(空)'}`,
    `常见入口文件：${ctx.entryFiles.join(', ') || '(未检测到)'}`,
    `启发式检测到的运行命令：${ctx.detectedRunCommand ?? '(无)'}`,
    `已检测快捷命令：${ctx.detectedCommands.map((c) => `${c.label}: ${c.command}`).join(' | ') || '(无)'}`,
    `环境变量键名（仅键名）：${ctx.envKeys.map((k) => `${k.key}(${k.filled ? '已填' : '未填'})`).join(', ') || '(无)'}`,
    `未填环境变量：${missingKeys.join(', ') || '(无)'}`,
    `环境状态：node_modules=${ctx.hasNodeModules}, venv=${ctx.hasVenv}, docker=${ctx.hasDocker}, mcp=${ctx.hasMcpConfig}`,
  ];

  if (ctx.packageJson) {
    const compactPkg = {
      name: ctx.packageJson.name,
      description: ctx.packageJson.description,
      scripts: ctx.packageJson.scripts,
      dependencies: Object.keys(ctx.packageJson.dependencies ?? {}).slice(0, 40),
      devDependencies: Object.keys(ctx.packageJson.devDependencies ?? {}).slice(0, 30),
    };
    promptParts.push(`package.json：\n${JSON.stringify(compactPkg, null, 2)}`);
  }
  if (ctx.pyprojectToml) {
    promptParts.push(`pyproject.toml（节选）：\n${ctx.pyprojectToml.slice(0, 2000)}`);
  }
  if (ctx.cargoToml) {
    promptParts.push(`Cargo.toml（节选）：\n${ctx.cargoToml.slice(0, 2000)}`);
  }
  if (ctx.goMod) {
    promptParts.push(`go.mod（节选）：\n${ctx.goMod.slice(0, 1500)}`);
  }
  if (ctx.readmeExcerpt) {
    promptParts.push(`README（前 3000 字）：\n${ctx.readmeExcerpt}`);
  }

  const content = await callChatCompletion(
    settings,
    [
      {
        role: 'system',
        content: [
          '你是资深软件架构师，要为一个两周后重新打开此项目的开发者生成一份「30 秒找回记忆 Runbook」。',
          '请只依据给定信息，不要编造命令、密钥或功能，也不要输出套话（如"采用 React + Tailwind 构建现代界面"）。',
          '严格输出合法 JSON 对象（不要额外解释）：',
          '{"summary":"一句话说明它是干嘛的（<=80字）","purpose":"稍展开的定位与使用场景（<=120字）","features":["最多4条具体功能或产出"],"runCommand":"单条推荐启动命令或null","prerequisites":["运行前必须准备的具体事项（如缺哪些env键、需先装依赖/开Docker/接设备）"],"quickCommands":[{"label":"简短用途","command":"可执行命令"}],"gotchas":["常见坑点或容易忘的细节"],"nextSteps":["可立刻推进的1-3个下一步"]}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: promptParts.join('\n\n'),
      },
    ],
    { temperature: 0.2, timeoutMs: 25_000 },
  );

  if (!content) return null;
  const parsed = parseLlmAnalysisJson(content);
  if (!parsed) return null;

  const fallback = buildHeuristicAnalysis(ctx);
  return {
    summary: parsed.summary,
    purpose: parsed.purpose,
    features: parsed.features.length > 0 ? parsed.features : fallback.features,
    runCommand: parsed.runCommand ?? ctx.detectedRunCommand,
    prerequisites: parsed.prerequisites.length > 0 ? parsed.prerequisites : fallback.prerequisites,
    quickCommands: parsed.quickCommands.length > 0 ? parsed.quickCommands : fallback.quickCommands,
    gotchas: parsed.gotchas.length > 0 ? parsed.gotchas : fallback.gotchas,
    nextSteps: parsed.nextSteps.length > 0 ? parsed.nextSteps : fallback.nextSteps,
    source: 'llm',
    analyzedAt: Date.now(),
  };
}

export async function analyzeProject(
  projectPath: string,
  settings: AppSettings,
): Promise<ProjectAnalysis> {
  const ctx = collectProjectContext(projectPath);

  if (isLlmConfigured(settings)) {
    const llmResult = await callLlmAnalyzer(ctx, settings);
    if (llmResult) {
      return llmResult;
    }
  }

  return buildHeuristicAnalysis(ctx);
}

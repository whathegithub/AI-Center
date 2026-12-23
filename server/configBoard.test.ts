import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import type {
  ConfigBoardPayload,
  ConfigBoardSection,
  ProjectCommandDTO,
  ProjectDTO,
} from './types.js';
import type { EnvKeyStatus } from './runner/inspect.js';

// Must be set before ./index.js (and ./config.js) is imported.
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-board-test-data-'));
process.env.LEDGER_DATA_DIR = testDataDir;

const { buildConfigBoard, parseConfigBoardStore, serializeConfigBoardStore } = await import(
  './configBoard.js'
);
const { inspectEnvFiles, detectProjectCommands } = await import('./runner/inspect.js');
const { createServer } = await import('./index.js');

const tempDirs: string[] = [testDataDir];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

function writeFile(root: string, rel: string, content: string, mode?: number): string {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  if (mode !== undefined) fs.chmodSync(full, mode);
  return full;
}

function makeProject(projectPath: string, overrides: Partial<ProjectDTO> = {}): ProjectDTO {
  return {
    id: 'test-project',
    path: projectPath,
    name: 'test-project',
    summary: null,
    summarySource: null,
    stack: [],
    status: 'active',
    stage: 'wip',
    icon: 'folder',
    accent: '#6366f1',
    runCommand: null,
    detectedRunCommand: null,
    previewUrl: null,
    coverUrl: null,
    repoUrl: null,
    deployUrl: null,
    commands: [],
    aiProfile: null,
    pathState: 'ok',
    pinned: false,
    tags: [],
    lastSeenAt: null,
    lastActiveAt: null,
    createdAt: 0,
    updatedAt: 0,
    unreadCount: 0,
    stalled: false,
    currentBranch: null,
    latestCommit: null,
    dirtyCount: 0,
    pinnedProgress: null,
    pendingChecklistCount: 0,
    degradedWatcher: false,
    reportedRuntime: null,
    runtime: {
      running: false,
      pid: null,
      command: null,
      url: null,
      startedAt: null,
      exitCode: null,
    },
    ...overrides,
  };
}

interface BoardOptions {
  runCommand?: string | null;
  detectedRunCommand?: string | null;
  previewUrl?: string | null;
  commands?: ProjectCommandDTO[];
  runtime?: ProjectDTO['runtime'];
  envKeys?: EnvKeyStatus[];
  detectedCommands?: ProjectCommandDTO[];
  manual?: ConfigBoardPayload['manual'];
}

async function buildBoard(root: string, options: BoardOptions = {}): Promise<ConfigBoardPayload> {
  const project = makeProject(root, {
    runCommand: options.runCommand ?? null,
    detectedRunCommand: options.detectedRunCommand ?? null,
    previewUrl: options.previewUrl ?? null,
    commands: options.commands ?? [],
    ...(options.runtime ? { runtime: options.runtime } : {}),
  });
  return buildConfigBoard({
    project,
    envKeys: options.envKeys ?? inspectEnvFiles(root),
    detectedCommands: options.detectedCommands ?? detectProjectCommands(root),
    manual: options.manual ?? { note: '', items: [] },
  });
}

function getSection(board: ConfigBoardPayload, id: string): ConfigBoardSection {
  const found = board.sections.find((section) => section.id === id);
  assert.ok(found, `section "${id}" should exist`);
  return found;
}

function itemById(board: ConfigBoardPayload, id: string) {
  const found = board.sections.flatMap((section) => section.items).find((item) => item.id === id);
  assert.ok(found, `item "${id}" should exist`);
  return found;
}

function itemByLabel(board: ConfigBoardPayload, label: string) {
  const found = board.sections
    .flatMap((section) => section.items)
    .find((item) => item.label === label);
  assert.ok(found, `item labelled "${label}" should exist`);
  return found;
}

const EXPECTED_SECTION_IDS = ['start', 'commands', 'env', 'integrations', 'toolchain', 'files'];
const EXPECTED_SECTION_TITLES = [
  '启动与运行',
  '常用命令',
  '环境变量',
  '接入与外部服务',
  '工具链与设备',
  '配置文件与目录',
];
const TONES = new Set(['ready', 'todo', 'warn', 'info']);

function assertBoardShape(board: ConfigBoardPayload): void {
  assert.deepEqual(
    board.sections.map((section) => section.id),
    EXPECTED_SECTION_IDS,
  );
  assert.deepEqual(
    board.sections.map((section) => section.title),
    EXPECTED_SECTION_TITLES,
  );
  for (const section of board.sections) {
    const description = section.description;
    assert.equal(typeof description, 'string', `${section.id} description`);
    assert.ok(description && description.length > 0, `${section.id} description non-empty`);
    assert.equal(typeof section.emptyText, 'string', `${section.id} emptyText`);
    assert.ok(section.emptyText.length > 0, `${section.id} emptyText non-empty`);
    assert.ok(Array.isArray(section.items));
  }

  for (const item of board.sections.flatMap((section) => section.items)) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['code', 'copyable', 'detail', 'href', 'id', 'label', 'tone', 'value'],
      `item ${item.id} has the full ConfigBoardItem shape`,
    );
    assert.equal(typeof item.id, 'string');
    assert.ok(item.id.length > 0);
    assert.equal(typeof item.label, 'string');
    assert.ok(item.label.length > 0);
    assert.ok(item.value === null || typeof item.value === 'string');
    assert.ok(item.detail === null || typeof item.detail === 'string');
    assert.ok(TONES.has(item.tone), `bad tone ${item.tone}`);
    assert.equal(typeof item.code, 'boolean');
    assert.equal(typeof item.copyable, 'boolean');
    assert.ok(item.href === null || typeof item.href === 'string');
  }

  const ids = board.sections.flatMap((section) => section.items.map((item) => item.id));
  assert.equal(new Set(ids).size, ids.length, 'item ids are unique across the board');

  const counted = { ready: 0, todo: 0, warn: 0, info: 0 };
  for (const section of board.sections) {
    for (const item of section.items) counted[item.tone] += 1;
  }
  assert.deepEqual(board.counts, counted);
  assert.ok(Number.isFinite(board.generatedAt));
  assert.ok(board.manual && typeof board.manual.note === 'string');
  assert.ok(Array.isArray(board.manual.items));
}

// ---------------------------------------------------------------------------
// Store parsing / serialization
// ---------------------------------------------------------------------------

test('config board store: parse/serialize tolerate missing, malformed and partial data', () => {
  for (const raw of [null, undefined, '', '   ', 'not json', 'null', '[]', '"text"', '42']) {
    assert.deepEqual(parseConfigBoardStore(raw), { note: '', items: [] }, `raw=${String(raw)}`);
  }
  assert.deepEqual(parseConfigBoardStore('{"note":42,"items":"nope"}'), {
    note: '',
    items: [],
  });
  assert.deepEqual(parseConfigBoardStore('{"note":"仅备注"}'), { note: '仅备注', items: [] });

  const store = {
    note: '上线前检查',
    items: [
      {
        id: 'a',
        label: '配置 API Key',
        value: '控制台 → 新建密钥',
        note: '找运维确认',
        done: true,
        createdAt: 100,
        updatedAt: 200,
      },
      {
        id: 'b',
        label: '开通数据库',
        value: '',
        note: null,
        done: false,
        createdAt: 300,
        updatedAt: 300,
      },
    ],
  };
  assert.deepEqual(parseConfigBoardStore(serializeConfigBoardStore(store)), store);
  assert.deepEqual(JSON.parse(serializeConfigBoardStore(store)), store);

  // Malformed rows are dropped, missing optional fields are normalised.
  const messy = {
    note: 'n',
    items: [
      null,
      { id: 'x', label: 'X' },
      { id: 'x', label: 'duplicate id' },
      { id: '', label: 'no id' },
      { id: 'no-label' },
      { id: 'z', label: 'Z', value: 5, done: 'yes', createdAt: 'bad' },
    ],
  };
  const parsed = parseConfigBoardStore(JSON.stringify(messy));
  assert.equal(parsed.note, 'n');
  assert.deepEqual(
    parsed.items.map((item) => item.id),
    ['x', 'z'],
  );
  assert.equal(parsed.items[0].value, '');
  assert.equal(parsed.items[0].note, null);
  assert.equal(parsed.items[0].done, false);
  assert.equal(typeof parsed.items[0].createdAt, 'number');
  assert.equal(parsed.items[1].value, '');
  assert.equal(parsed.items[1].done, false);
  assert.equal(parsed.items[1].createdAt, 0);
  assert.equal(parsed.items[1].updatedAt, 0);
});

// ---------------------------------------------------------------------------
// Missing / moved project path — must never throw
// ---------------------------------------------------------------------------

test('missing project path: returns six safe sections, respects manual and start items', async () => {
  const ghost = path.join(os.tmpdir(), `config-board-definitely-missing-${Date.now()}`);
  const manual = {
    note: '手工备注',
    items: [
      {
        id: 'manual-1',
        label: '申请 Key',
        value: '控制台',
        note: null,
        done: false,
        createdAt: 1,
        updatedAt: 2,
      },
    ],
  };

  const board = await buildConfigBoard({
    project: makeProject(ghost, {
      pathState: 'missing',
      runCommand: 'npm run dev',
      detectedRunCommand: null,
    }),
    envKeys: [],
    detectedCommands: [],
    manual,
  });

  assertBoardShape(board);
  assert.deepEqual(
    board.sections.map((section) => section.items.length),
    [1, 0, 0, 0, 0, 0],
  );
  assert.equal(board.sections[0].items[0].value, 'npm run dev');
  assert.equal(board.sections[0].items[0].detail, '手动设置');
  assert.equal(board.sections[0].items[0].tone, 'ready');
  assert.equal(board.sections[0].items[0].code, true);
  assert.equal(board.sections[0].items[0].copyable, true);
  assert.equal(board.counts.ready, 1);
  assert.equal(board.manual, manual, 'manual store is returned as passed in');
});

// ---------------------------------------------------------------------------
// Synthetic real-ish project: every discovery pipeline in one board
// ---------------------------------------------------------------------------

const SYNTH_README = [
  '# Demo Board App',
  '',
  '本地访问地址：http://127.0.0.1:4321',
  '',
  '## 快速开始',
  '',
  '```bash',
  '# 安装依赖',
  'npm install',
  '',
  '# 启动开发服务',
  'npm run dev',
  '',
  '# 运行测试',
  'npm test',
  '',
  '# 文档中的环境变量示例',
  'export DEMO_DOC_KEY=your-key',
  'DEMO_LOG_LEVEL=debug',
  'DEMO_PLACEHOLDER=your-key',
  'python demo.py --token <your-token>',
  '```',
  '',
  '## 可选环境变量',
  '',
  '| 变量名 | 默认值 | 说明 |',
  '| --- | --- | --- |',
  '| `DEMO_DATA_DIR` | `./data` | 数据目录 |',
  '| `DEMO_FEATURE_FLAG` | `off` | 功能开关 |',
  '',
  '## MCP 接入',
  '',
  '```json',
  '{',
  '  "mcpServers": {',
  '    "demo-mcp": { "command": "node", "args": ["mcp.js"] },',
  '    "demo-alt": { "command": "python3", "args": ["-m", "demo.mcp"] }',
  '  }',
  '}',
  '```',
  '',
  '无效的 JSON 片段应被忽略：',
  '',
  '```json',
  '{ "mcpServers": { "broken": ',
  '```',
  '',
  '```json',
  '{ "name": "not-an-mcp-server" }',
  '```',
  '',
  '## 备注',
  '',
  '以上内容仅用于测试。',
  '',
].join('\n');

const SYNTH_DOCS_MCP = [
  '# 文档里的 MCP 配置',
  '',
  '```json',
  '{',
  '  "mcpServers": {',
  '    "docs-mcp": { "command": "uvx", "args": ["docs-mcp"] }',
  '  }',
  '}',
  '```',
  '',
].join('\n');

const SYNTH_SETUP_SCRIPT = [
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  '',
  'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
  'DEMO_SCRIPT_VAR="${DEMO_SCRIPT_VAR:-fallback}"',
  'ARDUINO_CLI="${ARDUINO_CLI:-$ROOT_DIR/.tools/bin/arduino-cli}"',
  'LOCAL_ONLY="internal-only"',
  'export DEMO_EXPORTED_FLAG=1',
  '',
  'echo "$DEMO_SCRIPT_VAR"',
  '',
].join('\n');

const FAKE_ARDUINO_CLI = [
  '#!/bin/sh',
  'if [ "$1" = "version" ]; then',
  '  echo "arduino-cli  Version: 9.9.9 Commit: test"',
  'fi',
  '',
].join('\n');

const ENV_SECRET = 'sk-super-secret-value-99999';
const ENV_SECRET_2 = 'another-super-secret-77777';

function writeSyntheticProject(root: string): void {
  writeFile(root, 'README.md', SYNTH_README);
  writeFile(
    root,
    'package.json',
    JSON.stringify(
      {
        name: 'demo-board',
        version: '1.0.0',
        scripts: { dev: 'vite', build: 'vite build', test: 'node --test' },
      },
      null,
      2,
    ),
  );
  writeFile(
    root,
    'host/pyproject.toml',
    [
      '[project]',
      'name = "demo-host"',
      'version = "0.1.0"',
      'requires-python = ">=3.11"',
      '',
      '[project.scripts]',
      'demo-cli = "demo.cli:main"',
      'demo-mcp = "demo.mcp:main"',
      '',
    ].join('\n'),
  );
  writeFile(root, '.env.example', 'DEMO_API_KEY=\nDEMO_PORT=\nDEMO_EMPTY=\n');
  writeFile(
    root,
    '.env',
    `DEMO_API_KEY=${ENV_SECRET}\nDEMO_PORT=4321\nDEMO_EXTRA_SECRET=${ENV_SECRET_2}\n`,
  );
  writeFile(root, '.gitignore', 'node_modules/\n.env\n');
  writeFile(root, 'scripts/setup_demo.sh', SYNTH_SETUP_SCRIPT, 0o755);
  writeFile(root, '.venv/bin/demo-cli', '#!/bin/sh\necho demo\n', 0o755);
  writeFile(root, '.tools/bin/arduino-cli', FAKE_ARDUINO_CLI, 0o755);
  writeFile(root, '.models/small/weights.bin', 'fake-weights');
  writeFile(root, 'docs/mcp.md', SYNTH_DOCS_MCP);
  // Noise that must never show up in the board.
  writeFile(root, 'node_modules/left-pad/index.js', 'module.exports = 1;\n');
  writeFile(root, '.git/config', '[core]\n');
}

test('synthetic project: auto-discovers startup, commands, env keys, MCP, toolchain and files', async () => {
  const root = makeTempDir('config-board-synth-');
  writeSyntheticProject(root);

  const board = await buildBoard(root, {
    detectedRunCommand: 'npm run dev',
    commands: [{ label: '演示命令', command: 'echo demo' }],
  });
  assertBoardShape(board);

  // -- start ---------------------------------------------------------------
  const start = getSection(board, 'start');
  assert.deepEqual(
    start.items.map((item) => item.id),
    ['start:detected-run-command', 'start:readme-url'],
  );
  const detected = start.items[0];
  assert.equal(detected.label, '自动识别启动命令');
  assert.equal(detected.value, 'npm run dev');
  assert.equal(detected.detail, '来自项目清单/自动识别');
  assert.equal(detected.tone, 'ready');
  assert.equal(detected.code, true);
  assert.equal(detected.copyable, true);
  assert.equal(detected.href, null);

  const localUrl = start.items[1];
  assert.equal(localUrl.label, '文档中的本地地址');
  assert.equal(localUrl.value, 'http://127.0.0.1:4321');
  assert.equal(localUrl.href, 'http://127.0.0.1:4321');
  assert.equal(localUrl.tone, 'info');
  assert.match(localUrl.detail ?? '', /来自 README\.md/);

  // -- commands ------------------------------------------------------------
  const commands = getSection(board, 'commands');
  const commandValues = commands.items.map((item) => item.value ?? '');
  assert.equal(new Set(commandValues).size, commandValues.length, 'commands are deduped');
  assert.ok(commands.items.length <= 20, 'commands are capped');
  assert.ok(commands.items.every((item) => item.tone === 'info'));
  assert.ok(commands.items.every((item) => item.code && item.copyable));

  for (const expected of [
    'echo demo',
    'npm run dev',
    'npm run build',
    'npm test',
    path.join(root, '.venv/bin/demo-cli'),
    'demo-mcp',
    './scripts/setup_demo.sh',
    'npm install',
  ]) {
    assert.ok(commandValues.includes(expected), `command "${expected}" should be listed`);
  }

  const custom = commands.items.find((item) => item.value === 'echo demo');
  assert.equal(custom?.label, '演示命令');
  assert.equal(custom?.detail, '自定义');

  const devCommand = commands.items.find((item) => item.value === 'npm run dev');
  assert.equal(devCommand?.label, '开发模式 · dev');
  assert.match(devCommand?.detail ?? '', /来自 package\.json · vite/);
  assert.match(devCommand?.id ?? '', /^cmd:detected:/);

  const cliInstalled = commands.items.find((item) => item.id === 'cmd:cli:demo-cli');
  assert.equal(cliInstalled?.value, path.join(root, '.venv/bin/demo-cli'));
  assert.match(cliInstalled?.detail ?? '', /安装后可用的 CLI 入口/);
  assert.match(cliInstalled?.detail ?? '', /host\/pyproject\.toml/);

  const cliBare = commands.items.find((item) => item.id === 'cmd:cli:demo-mcp');
  assert.equal(cliBare?.value, 'demo-mcp', 'uninstalled entry point falls back to the bare name');
  assert.match(cliBare?.detail ?? '', /安装后可用的 CLI 入口/);

  const scriptCommand = commands.items.find((item) => item.value === './scripts/setup_demo.sh');
  assert.equal(scriptCommand?.detail, '项目脚本');
  assert.equal(scriptCommand?.label, '脚本 · setup_demo.sh');

  const installCommand = commands.items.find((item) => item.value === 'npm install');
  assert.equal(installCommand?.label, '安装依赖');
  assert.equal(installCommand?.detail, '来自 README.md');

  // Assignment-only lines and placeholder examples are not commands.
  for (const value of commandValues) {
    assert.ok(!value.startsWith('export '), `export line leaked into commands: ${value}`);
    assert.ok(!value.includes('<your-token>'), `placeholder leaked into commands: ${value}`);
    assert.ok(!value.startsWith('DEMO_LOG_LEVEL='), 'assignment-only line leaked into commands');
    assert.ok(!value.startsWith('DEMO_PLACEHOLDER='), 'assignment-only line leaked into commands');
  }

  // -- env (key names only, values never exposed) --------------------------
  const env = getSection(board, 'env');
  const envByLabel = new Map(env.items.map((item) => [item.label, item]));
  assert.equal(env.items.length, new Set(env.items.map((item) => item.label)).size);
  assert.ok(env.items.length <= 30);
  assert.ok(env.items.every((item) => item.value === null), 'env rows must never carry a value');
  assert.ok(env.items.every((item) => item.copyable === true));

  const apiKey = envByLabel.get('DEMO_API_KEY');
  assert.equal(apiKey?.tone, 'ready');
  assert.equal(apiKey?.detail, '.env · 已填写');
  assert.equal(apiKey?.id, 'env:DEMO_API_KEY');
  assert.equal(envByLabel.get('DEMO_EXTRA_SECRET')?.tone, 'ready');

  const port = envByLabel.get('DEMO_PORT');
  assert.equal(port?.tone, 'ready');
  assert.equal(port?.detail, '.env · 已填写');
  assert.equal(
    env.items.filter((item) => item.label === 'DEMO_PORT').length,
    1,
    '.env row wins over the docs row for the same key',
  );

  const emptyKey = envByLabel.get('DEMO_EMPTY');
  assert.equal(emptyKey?.tone, 'todo');
  assert.equal(emptyKey?.detail, '.env.example · 未填写');

  const docKey = envByLabel.get('DEMO_DOC_KEY');
  assert.equal(docKey?.tone, 'info');
  assert.match(docKey?.detail ?? '', /文档提及/);
  assert.match(docKey?.detail ?? '', /未发现 \.env 配置/);

  const dataDir = envByLabel.get('DEMO_DATA_DIR');
  assert.equal(dataDir?.tone, 'info');
  assert.match(dataDir?.detail ?? '', /未发现 \.env 配置/);
  assert.match(dataDir?.detail ?? '', /默认 \.\/data/);

  assert.equal(envByLabel.get('DEMO_FEATURE_FLAG')?.tone, 'info');
  assert.match(envByLabel.get('DEMO_FEATURE_FLAG')?.detail ?? '', /默认 off/);

  const scriptVar = envByLabel.get('DEMO_SCRIPT_VAR');
  assert.equal(scriptVar?.tone, 'info');
  assert.match(scriptVar?.detail ?? '', /脚本可配置变量/);
  assert.match(scriptVar?.detail ?? '', /默认 fallback/);

  const arduinoVar = envByLabel.get('ARDUINO_CLI');
  assert.match(arduinoVar?.detail ?? '', /脚本可配置变量/);
  assert.match(arduinoVar?.detail ?? '', /默认 \$ROOT_DIR\/\.tools\/bin\/arduino-cli/);

  assert.equal(envByLabel.get('DEMO_EXPORTED_FLAG')?.tone, 'info');
  assert.match(envByLabel.get('DEMO_EXPORTED_FLAG')?.detail ?? '', /脚本可配置变量/);

  for (const blocked of ['PATH', 'BASH_SOURCE', 'HOME', 'PWD', 'LOCAL_ONLY']) {
    assert.ok(!envByLabel.has(blocked), `"${blocked}" should not be reported as an env key`);
  }

  // SECURITY: no .env value may appear anywhere in the serialized board.
  const serialized = JSON.stringify(board);
  assert.ok(!serialized.includes(ENV_SECRET), 'secret .env value leaked into board JSON');
  assert.ok(!serialized.includes(ENV_SECRET_2), 'second secret .env value leaked into board JSON');

  // -- integrations --------------------------------------------------------
  const integrations = getSection(board, 'integrations');
  assert.deepEqual(
    integrations.items.map((item) => item.label),
    ['MCP · demo-mcp', 'MCP · demo-alt', 'MCP · docs-mcp'],
  );
  for (const item of integrations.items) {
    assert.equal(item.tone, 'ready');
    assert.equal(item.code, true);
    assert.equal(item.copyable, true);
    assert.match(item.detail ?? '', /复制到 MCP 客户端即可接入/);
  }
  const firstMcp = integrations.items[0];
  assert.equal(firstMcp.id, 'integration:mcp:demo-mcp');
  assert.equal(firstMcp.detail, '来自 README.md · 复制到 MCP 客户端即可接入');
  assert.deepEqual(JSON.parse(firstMcp.value ?? '{}'), {
    mcpServers: { 'demo-mcp': { command: 'node', args: ['mcp.js'] } },
  });
  assert.deepEqual(JSON.parse(integrations.items[1].value ?? '{}'), {
    mcpServers: { 'demo-alt': { command: 'python3', args: ['-m', 'demo.mcp'] } },
  });
  assert.equal(integrations.items[2].detail, '来自 docs/mcp.md · 复制到 MCP 客户端即可接入');
  assert.ok(
    !JSON.stringify(integrations).includes('broken'),
    'invalid JSON fenced blocks must be skipped',
  );

  // -- toolchain -----------------------------------------------------------
  const toolchain = getSection(board, 'toolchain');
  const toolIds = toolchain.items.map((item) => item.id);
  for (const id of [
    'tool:node',
    'tool:npm',
    'tool:python',
    'tool:venv',
    'tool:arduino-cli',
    'tool:models',
  ]) {
    assert.ok(toolIds.includes(id), `toolchain should contain ${id}`);
  }
  assert.ok(!toolIds.includes('tool:adb'));
  assert.ok(!toolIds.includes('device:serial'));
  assert.ok(!toolIds.includes('tool:docker'));
  assert.ok(toolchain.items.length <= 15);

  const venv = itemById(board, 'tool:venv');
  assert.equal(venv.value, '.venv');
  assert.equal(venv.tone, 'ready');
  assert.equal(venv.code, true);
  assert.match(venv.detail ?? '', /demo-cli/);
  assert.match(venv.detail ?? '', /Python 虚拟环境/);

  const arduino = itemById(board, 'tool:arduino-cli');
  assert.equal(arduino.value, '.tools/bin/arduino-cli');
  assert.equal(arduino.tone, 'ready');
  assert.match(arduino.detail ?? '', /9\.9\.9/);
  assert.match(arduino.detail ?? '', /ARDUINO_CLI/);

  const models = itemById(board, 'tool:models');
  assert.equal(models.value, '.models');
  assert.equal(models.tone, 'ready');
  assert.match(models.detail ?? '', /small/);

  const python = itemById(board, 'tool:python');
  assert.equal(python.label, 'Python');
  assert.match(python.detail ?? '', /host\/pyproject\.toml/);
  assert.match(python.detail ?? '', /requires-python >=3\.11/);

  const node = itemById(board, 'tool:node');
  assert.equal(node.label, 'Node.js');
  assert.match(node.detail ?? '', /package\.json/);

  // -- files ---------------------------------------------------------------
  const files = getSection(board, 'files');
  const fileLabels = files.items.map((item) => item.label);
  for (const rel of [
    'README.md',
    'package.json',
    'host/pyproject.toml',
    '.env',
    '.env.example',
    '.gitignore',
    '.venv',
    '.tools',
    '.models',
    'host',
    'scripts',
    'scripts/setup_demo.sh',
    'docs',
    'docs/mcp.md',
  ]) {
    assert.ok(fileLabels.includes(rel), `files section should include ${rel}`);
  }
  assert.ok(files.items.length <= 24);
  assert.ok(!fileLabels.includes('node_modules'));
  assert.ok(!fileLabels.some((label) => label.includes('node_modules')));
  assert.ok(!fileLabels.includes('.git'));
  for (const item of files.items) {
    assert.equal(item.value, null);
    assert.equal(item.tone, 'info');
    assert.equal(item.code, true);
    assert.equal(item.copyable, true);
    assert.equal(item.id, `file:${item.label}`);
  }
  assert.equal(itemByLabel(board, 'README.md').detail, '项目说明与使用方式');
  assert.equal(itemByLabel(board, 'host/pyproject.toml').detail, 'Python 元数据与入口');
  assert.match(itemByLabel(board, '.env').detail ?? '', /仅检查键名|不读取明文/);
  assert.match(itemByLabel(board, 'scripts/setup_demo.sh').detail ?? '', /脚本/);

  // docs-first ordering: README before manifests, manifests before scripts.
  assert.ok(fileLabels.indexOf('README.md') < fileLabels.indexOf('package.json'));
  assert.ok(fileLabels.indexOf('package.json') < fileLabels.indexOf('scripts/setup_demo.sh'));
});

// ---------------------------------------------------------------------------
// MCP fallback: pyproject console script ending in -mcp, no JSON snippet
// ---------------------------------------------------------------------------

test('integrations: falls back to a pyproject "-mcp" console script when no MCP JSON exists', async () => {
  const root = makeTempDir('config-board-mcp-fallback-');
  writeFile(
    root,
    'pyproject.toml',
    [
      '[project]',
      'name = "fallback-demo"',
      '',
      '[project.scripts]',
      'fallback-cli = "fallback.cli:main"',
      'fallback-mcp = "fallback.mcp:main"',
      '',
    ].join('\n'),
  );
  writeFile(root, '.venv/bin/fallback-mcp', '#!/bin/sh\nexit 0\n', 0o755);

  const board = await buildBoard(root);
  assertBoardShape(board);

  const integrations = getSection(board, 'integrations');
  assert.equal(integrations.items.length, 1);
  const item = integrations.items[0];
  assert.equal(item.id, 'integration:mcp:fallback-mcp');
  assert.equal(item.label, 'MCP · fallback');
  assert.equal(item.value, path.join(root, '.venv/bin/fallback-mcp'));
  assert.match(item.detail ?? '', /MCP Server 入口/);
  assert.equal(item.tone, 'ready');
  assert.equal(item.code, true);
  assert.equal(item.copyable, true);
});

// ---------------------------------------------------------------------------
// start section variants (manual command, auto command, runtime state, URLs)
// ---------------------------------------------------------------------------

test('start section: manual/auto command, preview URL, runtime state and URL dedupe', async () => {
  const ghost = path.join(os.tmpdir(), `config-board-start-${Date.now()}`);

  const board = await buildConfigBoard({
    project: makeProject(ghost, {
      runCommand: 'npm run serve',
      detectedRunCommand: 'npm run dev',
      previewUrl: 'http://localhost:3000',
      runtime: {
        running: true,
        pid: 4242,
        command: 'npm run serve',
        url: 'http://localhost:3000',
        startedAt: 1_700_000_000_000,
        exitCode: null,
      },
    }),
    envKeys: [],
    detectedCommands: [],
    manual: { note: '', items: [] },
  });
  assertBoardShape(board);

  const start = getSection(board, 'start');
  assert.deepEqual(
    start.items.map((item) => item.id),
    ['start:run-command', 'start:detected-run-command', 'start:preview-url', 'start:runtime-status'],
  );
  const [manualCommand, autoCommand, preview, status] = start.items;
  assert.equal(manualCommand.label, '启动命令');
  assert.equal(manualCommand.value, 'npm run serve');
  assert.equal(manualCommand.detail, '手动设置');
  assert.equal(manualCommand.tone, 'ready');

  assert.equal(autoCommand.label, '自动识别启动命令');
  assert.equal(autoCommand.value, 'npm run dev');
  assert.equal(autoCommand.detail, '来自项目清单/自动识别');

  assert.equal(preview.label, '预览地址');
  assert.equal(preview.value, 'http://localhost:3000');
  assert.equal(preview.href, 'http://localhost:3000');
  assert.equal(preview.code, true);
  assert.equal(preview.copyable, true);

  assert.equal(status.label, '运行状态');
  assert.equal(status.value, '运行中');
  assert.equal(status.tone, 'ready');
  assert.match(status.detail ?? '', /PID 4242/);
  assert.match(status.detail ?? '', /npm run serve/);
  assert.match(status.detail ?? '', /localhost:3000/);

  // runtime.url without previewUrl → its own 运行地址 item; equal auto/manual command is not repeated.
  const second = await buildConfigBoard({
    project: makeProject(ghost, {
      runCommand: 'node server.js',
      detectedRunCommand: 'node server.js',
      runtime: {
        running: true,
        pid: 7,
        command: 'node server.js',
        url: 'http://127.0.0.1:9999',
        startedAt: null,
        exitCode: null,
      },
    }),
    envKeys: [],
    detectedCommands: [],
    manual: { note: '', items: [] },
  });
  assertBoardShape(second);
  const secondStart = getSection(second, 'start');
  assert.ok(!secondStart.items.some((item) => item.id === 'start:detected-run-command'));
  const runUrl = secondStart.items.find((item) => item.id === 'start:runtime-url');
  assert.ok(runUrl);
  assert.equal(runUrl.label, '运行地址');
  assert.equal(runUrl.href, 'http://127.0.0.1:9999');
  assert.equal(runUrl.code, true);
  assert.equal(runUrl.copyable, true);
  assert.ok(!secondStart.items.some((item) => item.id === 'start:readme-url'));

  // No runtime and no preview: nothing to show in start (emptyText takes over).
  const third = await buildConfigBoard({
    project: makeProject(ghost),
    envKeys: [],
    detectedCommands: [],
    manual: { note: '', items: [] },
  });
  assert.equal(getSection(third, 'start').items.length, 0);
  assert.ok(getSection(third, 'start').emptyText.length > 0);
});

// ---------------------------------------------------------------------------
// Serial device detection must not assume a machine state
// ---------------------------------------------------------------------------

test('serial device: docs mention usbmodem → item reflects the real /dev state', async () => {
  const root = makeTempDir('config-board-serial-');
  writeFile(
    root,
    'README.md',
    ['# Serial Demo', '', '```bash', 'ls /dev/cu.usbmodem*', '```', ''].join('\n'),
  );

  const board = await buildConfigBoard({
    project: makeProject(root),
    envKeys: [],
    detectedCommands: [],
    manual: { note: '', items: [] },
  });
  assertBoardShape(board);

  const toolchain = getSection(board, 'toolchain');
  const serial = toolchain.items.find((item) => item.id === 'device:serial');
  assert.ok(serial, 'serial item should be present when docs mention usbmodem');
  assert.equal(serial.label, 'USB 串口设备');
  assert.equal(serial.code, true);
  assert.equal(serial.copyable, true);

  if (serial.tone === 'ready') {
    assert.match(serial.value ?? '', /^\/dev\/cu\./);
    assert.equal(serial.detail, '当前已连接');
  } else {
    assert.equal(serial.tone, 'warn');
    assert.equal(serial.value, null);
    assert.match(serial.detail ?? '', /未检测到 \/dev\/cu\.usbmodem\*/);
  }
});

// ---------------------------------------------------------------------------
// API integration: GET auto board + PUT manual checklist persistence
// ---------------------------------------------------------------------------

function writeApiProject(root: string): void {
  writeFile(
    root,
    'README.md',
    [
      '# API Board Demo',
      '',
      '本地预览：http://127.0.0.1:5173',
      '',
      '## 快速开始',
      '',
      '```bash',
      '# 启动服务',
      'npm run dev',
      '```',
      '',
      '## 环境变量',
      '',
      '| 名称 | 默认值 | 说明 |',
      '| --- | --- | --- |',
      '| `API_TOKEN` | - | 访问令牌 |',
      '| `DEBUG_MODE` | `0` | 调试开关 |',
      '',
    ].join('\n'),
  );
  writeFile(
    root,
    'package.json',
    JSON.stringify({ name: 'api-board-demo', scripts: { dev: 'vite', build: 'vite build' } }),
  );
  writeFile(root, '.env.example', 'API_TOKEN=\nDEBUG_MODE=\n');
  writeFile(root, '.env', 'API_TOKEN=sk-api-secret-123456\n');
  writeFile(root, 'vite.config.ts', 'export default {};\n');
  writeFile(root, '.gitignore', 'node_modules/\n');
}

test('API: GET config-board auto-discovers; PUT persists note + manual items and timestamps', async () => {
  const root = makeTempDir('config-board-api-');
  writeApiProject(root);
  const secret = 'sk-api-secret-123456';
  const host = '127.0.0.1:8787';

  const { app } = await createServer({
    dbPath: ':memory:',
    port: 8787,
    startScheduler: false,
    disableWatchers: true,
  });

  try {
    const imp = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { host },
      payload: { paths: [root] },
    });
    assert.equal(imp.statusCode, 201);
    const projectId = (imp.json() as { created: Array<{ id: string }> }).created[0].id;

    // Configure a manual run command, preview URL and custom command through the normal API.
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${projectId}`,
      headers: { host },
      payload: {
        runCommand: 'node custom-server.js',
        previewUrl: 'http://localhost:5173',
        commands: [{ label: '冒烟脚本', command: 'node scripts/smoke.js' }],
      },
    });
    assert.equal(patch.statusCode, 200);

    // --- GET auto board ----------------------------------------------------
    const firstGet = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
    });
    assert.equal(firstGet.statusCode, 200);
    const board = firstGet.json() as ConfigBoardPayload;
    assertBoardShape(board);
    assert.deepEqual(board.manual, { note: '', items: [] });

    const start = getSection(board, 'start');
    assert.equal(itemById(board, 'start:run-command').value, 'node custom-server.js');
    assert.equal(itemById(board, 'start:detected-run-command').value, 'npm run dev');
    assert.equal(itemById(board, 'start:preview-url').href, 'http://localhost:5173');
    // previewUrl exists → no fallback "文档中的本地地址" row.
    assert.ok(!start.items.some((item) => item.id === 'start:readme-url'));

    const commandValues = getSection(board, 'commands').items.map((item) => item.value);
    assert.ok(commandValues.includes('node scripts/smoke.js'));
    assert.ok(commandValues.includes('npm run dev'));
    assert.ok(commandValues.includes('npm run build'));
    const smoke = getSection(board, 'commands').items.find(
      (item) => item.value === 'node scripts/smoke.js',
    );
    assert.equal(smoke?.label, '冒烟脚本');
    assert.equal(smoke?.detail, '自定义');

    // .env status rows (ready/todo) + docs keys deduped.
    const env = getSection(board, 'env');
    assert.equal(itemById(board, 'env:API_TOKEN').tone, 'ready');
    assert.equal(itemById(board, 'env:API_TOKEN').detail, '.env · 已填写');
    assert.equal(itemById(board, 'env:API_TOKEN').value, null);
    assert.equal(itemById(board, 'env:DEBUG_MODE').tone, 'todo');
    assert.equal(itemById(board, 'env:DEBUG_MODE').detail, '.env.example · 未填写');
    assert.equal(
      env.items.filter((item) => item.label === 'API_TOKEN').length,
      1,
      'docs row must not duplicate the .env row',
    );

    // The secret .env value must not appear anywhere in the HTTP response.
    assert.ok(!firstGet.body.includes(secret), 'secret .env value leaked in API response');

    // Files: .env listing is fine (name only), values are not read.
    const fileLabels = getSection(board, 'files').items.map((item) => item.label);
    for (const rel of ['README.md', 'package.json', 'vite.config.ts', '.gitignore', '.env']) {
      assert.ok(fileLabels.includes(rel), `files should include ${rel}`);
    }

    // --- PUT: note + manual items -----------------------------------------
    const put1 = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
      payload: {
        note: '部署前检查',
        items: [
          { id: 'manual-1', label: '申请 API Key', value: '控制台 → 新建', note: '找运维', done: false },
          { id: 'manual-2', label: '建表', value: 'CREATE TABLE ...', done: true },
        ],
      },
    });
    assert.equal(put1.statusCode, 200);
    const afterPut1 = put1.json() as ConfigBoardPayload;
    assertBoardShape(afterPut1);
    assert.equal(afterPut1.manual.note, '部署前检查');
    assert.equal(afterPut1.manual.items.length, 2);

    const m1 = afterPut1.manual.items.find((item) => item.id === 'manual-1')!;
    const m2 = afterPut1.manual.items.find((item) => item.id === 'manual-2')!;
    assert.equal(m1.label, '申请 API Key');
    assert.equal(m1.value, '控制台 → 新建');
    assert.equal(m1.note, '找运维');
    assert.equal(m1.done, false);
    assert.equal(typeof m1.createdAt, 'number');
    assert.equal(typeof m1.updatedAt, 'number');
    assert.ok(m1.createdAt > 0);
    assert.equal(m1.createdAt, m1.updatedAt);
    assert.equal(m2.done, true, 'done defaults to the provided value');
    assert.equal(m2.note, null);

    // GET again: persisted.
    const get2 = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
    });
    assert.equal(get2.statusCode, 200);
    assert.deepEqual((get2.json() as ConfigBoardPayload).manual, afterPut1.manual);

    // --- PUT: update existing item (createdAt preserved) + add new item ----
    await new Promise((resolve) => setTimeout(resolve, 12));
    const put2 = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
      payload: {
        items: [
          { id: 'manual-1', label: '申请 API Key（已更新）', value: '控制台 → 新建', note: '已联系', done: true },
          { id: 'manual-3', label: '新增步骤', value: 'npm run build' },
        ],
      },
    });
    assert.equal(put2.statusCode, 200);
    const afterPut2 = put2.json() as ConfigBoardPayload;
    assertBoardShape(afterPut2);
    assert.equal(afterPut2.manual.note, '部署前检查', 'omitted note keeps the previous note');
    assert.deepEqual(
      afterPut2.manual.items.map((item) => item.id).sort(),
      ['manual-1', 'manual-3'],
    );
    const updated1 = afterPut2.manual.items.find((item) => item.id === 'manual-1')!;
    assert.equal(updated1.label, '申请 API Key（已更新）');
    assert.equal(updated1.done, true);
    assert.equal(updated1.note, '已联系');
    assert.equal(updated1.createdAt, m1.createdAt, 'createdAt is preserved on update');
    assert.ok(updated1.updatedAt > m1.updatedAt, 'updatedAt advances on update');
    const added3 = afterPut2.manual.items.find((item) => item.id === 'manual-3')!;
    assert.equal(added3.done, false);
    assert.equal(added3.note, null);
    assert.equal(typeof added3.createdAt, 'number');
    assert.equal(added3.createdAt, added3.updatedAt);

    // --- PUT: note only keeps the items ------------------------------------
    const put3 = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
      payload: { note: '最终备注' },
    });
    assert.equal(put3.statusCode, 200);
    const afterPut3 = put3.json() as ConfigBoardPayload;
    assert.equal(afterPut3.manual.note, '最终备注');
    assert.deepEqual(
      afterPut3.manual.items.map((item) => item.id).sort(),
      ['manual-1', 'manual-3'],
    );

    const get3 = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
    });
    assert.equal(get3.statusCode, 200);
    assert.deepEqual((get3.json() as ConfigBoardPayload).manual, afterPut3.manual);

    // --- validation / 404 --------------------------------------------------
    const bad = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/config-board`,
      headers: { host },
      payload: { items: [{ id: 'bad id!', label: 'x', value: '' }] },
    });
    assert.equal(bad.statusCode, 400);

    const missing = await app.inject({
      method: 'GET',
      url: '/api/projects/does-not-exist/config-board',
      headers: { host },
    });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
  }
});

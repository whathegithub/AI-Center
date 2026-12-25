import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  collectProjectMapSnapshot,
  parseProjectMapMarkdown,
} from './collectors/projectMap.js';
import { diffProjectMapSnapshots } from './diff/index.js';
import { handleMcpRequest } from './mcp.js';

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-pmap-data-'));
process.env.LEDGER_DATA_DIR = testDataDir;
const { createServer } = await import('./index.js');

after(() => {
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('projectMap parser: frontmatter, checkbox & emoji statuses, auto progress, and .ai fallback', () => {
  const sample = `---
stage: wip  # active dev
focus: 联调音频流与端侧推理
updated_at: 2026-12-25
---

# 项目地图 · DemoApp

## 一句话状态
离线语音合成工具，基础引擎已跑通，正在做实时流式输出。

## 模块进展
- [x] **模型加载器** — 支持量化权重秒级加载
- [-] **流式推理管道** — 已跑通首包输出，延迟优化中
- [!] **Android JNI 封装** — 卡在 arm64-v8a 符号冲突
- [ ] **UI 调试面板** — 待开始

## 下一步
1. 排查 JNI 符号冲突
2. 补齐基准延迟测试

## 关键决策 / 避坑
- 采用双缓冲队列避免音频播放抖动
`;

  const parsed = parseProjectMapMarkdown(sample);
  assert.equal(parsed.exists, true);
  assert.equal(parsed.stage, 'wip');
  assert.equal(parsed.focus, '联调音频流与端侧推理');
  assert.equal(parsed.updatedAtText, '2026-12-25');
  assert.equal(parsed.progress, 25); // 1 done / 4 total
  assert.deepEqual(parsed.counts, { done: 1, inProgress: 1, blocked: 1, todo: 1, total: 4 });
  assert.equal(parsed.modules[0].name, '模型加载器');
  assert.equal(parsed.modules[0].status, 'done');
  assert.equal(parsed.modules[1].status, 'in_progress');
  assert.equal(parsed.modules[2].status, 'blocked');
  assert.equal(parsed.modules[3].status, 'todo');
  assert.equal(parsed.nextSteps.length, 2);
  assert.equal(parsed.decisions.length, 1);

  // Emoji fallback + .ai/PROJECT_MAP.md discovery
  const dir = makeTempDir('pmap-dot-ai-');
  try {
    fs.mkdirSync(path.join(dir, '.ai'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.ai', 'PROJECT_MAP.md'),
      `# Map\n\n## Progress\n- ✅ Auth — ready\n- 🚧 Billing — WIP\n`,
      'utf8',
    );
    const snap = collectProjectMapSnapshot(dir);
    assert.equal(snap.exists, true);
    assert.equal(snap.file, '.ai/PROJECT_MAP.md');
    assert.equal(snap.counts.done, 1);
    assert.equal(snap.counts.inProgress, 1);
    assert.equal(snap.progress, 50);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('projectMap diff: generates human-readable creation and module transition events', () => {
  const empty = collectProjectMapSnapshot(path.join(os.tmpdir(), 'non-existent-pmap-dir-12345'));
  const v1 = parseProjectMapMarkdown(`---
focus: 模块 A 开发
---
## 模块进展
- [-] **模块 A** — 开发中
- [ ] **模块 B** — 待开始
`);
  const created = diffProjectMapSnapshots(empty, v1, 1000);
  assert.equal(created.length, 1);
  assert.equal(created[0].type, 'project_map_updated');
  assert.match(created[0].title, /建立项目地图/);

  // Same content -> no diff event
  assert.equal(diffProjectMapSnapshots(v1, v1, 2000).length, 0);

  const v2 = parseProjectMapMarkdown(`---
focus: 解决模块 B 阻塞
---
## 模块进展
- [x] **模块 A** — 已完成
- [!] **模块 B** — 缺少设备
`);
  const updated = diffProjectMapSnapshots(v1, v2, 3000);
  assert.equal(updated.length, 1);
  assert.match(updated[0].title, /完成「模块 A」/);
  assert.match(updated[0].title, /新增卡点「模块 B」/);
  assert.match(updated[0].title, /聚焦：解决模块 B 阻塞/);
});

test('projectMap end-to-end: per-project file init, live collection, FTS search, and MCP write-back', async () => {
  const projDir = makeTempDir('pmap-project-');
  try {
    fs.writeFileSync(path.join(projDir, 'README.md'), '# Sample Tool\n\nDemo project.\n');

    const { app, scheduler } = await createServer({
      dbPath: ':memory:',
      port: 8787,
      startScheduler: false,
      disableWatchers: true,
    });

    try {
      const imp = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { host: '127.0.0.1:8787' },
        payload: { paths: [projDir] },
      });
      assert.equal(imp.statusCode, 201);
      const projectId = (imp.json() as { created: Array<{ id: string }> }).created[0].id;
      await scheduler.collectProject(projectId, true);

      // 1. Before init: no PROJECT_MAP.md in monitored project
      const beforeRes = await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/project-map`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(beforeRes.statusCode, 200);
      const beforeBody = beforeRes.json() as {
        map: { exists: boolean };
        raw: string | null;
        initPrompt: string;
      };
      assert.equal(beforeBody.map.exists, false);
      assert.equal(beforeBody.raw, null);
      assert.match(beforeBody.initPrompt, /PROJECT_MAP\.md/);

      // 2. Init writes PROJECT_MAP.md into the monitored project directory
      const initRes = await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/project-map/init`,
        headers: { host: '127.0.0.1:8787' },
        payload: { location: 'root' },
      });
      assert.equal(initRes.statusCode, 200);
      const mapFilePath = path.join(projDir, 'PROJECT_MAP.md');
      assert.equal(fs.existsSync(mapFilePath), true);

      // Duplicate init without overwrite should return 409
      const dupInit = await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/project-map/init`,
        headers: { host: '127.0.0.1:8787' },
        payload: { location: 'root' },
      });
      assert.equal(dupInit.statusCode, 409);

      // 3. External AI edits that project's own PROJECT_MAP.md -> AI-Center collects & diffs
      fs.writeFileSync(
        mapFilePath,
        `---
stage: wip
focus: 实现蓝牙配网协议
updated_at: 2026-12-25
---

# 项目地图 · Sample Tool

## 一句话状态
蓝牙配网助手。

## 模块进展
- [x] **基础框架搭建** — 完成
- [x] **核心功能开发** — 配网状态机完成
- [-] **联调与验证** — 真机测试中
`,
        'utf8',
      );
      await scheduler.collectProject(projectId, false);

      const dossierRes = await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/dossier`,
        headers: { host: '127.0.0.1:8787' },
      });
      const dossier = dossierRes.json() as {
        project: { projectMap: { exists: boolean; focus: string; progress: number } };
        workSessions: Array<{ events: Array<{ type: string; title: string }> }>;
      };
      assert.equal(dossier.project.projectMap.exists, true);
      assert.equal(dossier.project.projectMap.focus, '实现蓝牙配网协议');
      assert.equal(dossier.project.projectMap.progress, 67);

      const allEvents = dossier.workSessions.flatMap((s) => s.events);
      assert.ok(
        allEvents.some(
          (e) => e.type === 'project_map_updated' && e.title.includes('核心功能开发'),
        ),
      );

      // FTS search finds terms inside PROJECT_MAP.md (unicode61 matches token prefixes)
      const searchRes = await app.inject({
        method: 'GET',
        url: `/api/search?q=${encodeURIComponent('实现蓝牙配网')}`,
        headers: { host: '127.0.0.1:8787' },
      });
      const searchBody = searchRes.json() as { groups: Array<{ projectId: string }> };
      assert.ok(searchBody.groups.some((g) => g.projectId === projectId));

      // 4. MCP endpoint rejects secret & writes clean SSOT file back to monitored project
      const secretReject = await app.inject({
        method: 'POST',
        url: '/api/mcp/project-map',
        headers: { host: '127.0.0.1:8787' },
        payload: { path: projDir, focus: 'token sk-1234567890abcdef123456' },
      });
      assert.equal(secretReject.statusCode, 400);

      const mcpUpdate = await app.inject({
        method: 'POST',
        url: '/api/mcp/project-map',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          path: projDir,
          stage: 'ready',
          focus: '发布 v1.0',
          overview: '蓝牙配网助手已完成联调。',
          modules: [
            { name: '基础框架搭建', status: 'done', detail: '完成' },
            { name: '核心功能开发', status: 'done', detail: '配网状态机完成' },
            { name: '联调与验证', status: 'done', detail: '真机全部通过' },
          ],
          nextSteps: ['打包发布'],
        },
      });
      assert.equal(mcpUpdate.statusCode, 200);
      assert.match(fs.readFileSync(mapFilePath, 'utf8'), /发布 v1\.0/);

      // 5. MCP info & tools/list include projectMapRuleSnippet & update_project_map
      const mcpInfo = (
        await app.inject({
          method: 'GET',
          url: '/api/mcp/info',
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { projectMapRuleSnippet: string };
      assert.match(mcpInfo.projectMapRuleSnippet, /PROJECT_MAP\.md/);

      const toolsRes = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const tools = (toolsRes?.result as { tools: Array<{ name: string }> }).tools;
      assert.ok(tools.some((t) => t.name === 'update_project_map'));
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

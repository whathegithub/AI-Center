import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-test-data-'));
process.env.LEDGER_DATA_DIR = testDataDir;
const { createServer } = await import('./index.js');

after(() => {
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    stdio: 'ignore',
  });
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('security: blocks invalid Host and cross-origin write requests', async () => {
  const { app } = await createServer({ dbPath: ':memory:', port: 8787, startScheduler: false, disableWatchers: true });
  try {
    const badHost = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { host: 'evil.com:8787' },
    });
    assert.equal(badHost.statusCode, 403);

    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { host: '127.0.0.1:8787', origin: 'https://evil.example' },
      payload: { paths: ['/tmp'] },
    });
    assert.equal(badOrigin.statusCode, 403);

    const ok = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { host: '127.0.0.1:8787' },
    });
    assert.equal(ok.statusCode, 200);
  } finally {
    await app.close();
  }
});

test('git lifecycle: baseline backfill, commits, branch switch without false commits, manifest diff, notes, search, and repoint', async () => {
  const repoDir = makeTempDir('ledger-git-');
  const renamedDir = `${repoDir}-moved`;
  try {
    git(repoDir, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n\nA local ledger test repo.\n');
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0', dependencies: { fastify: '^5.0.0' } }, null, 2),
    );
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'initial setup']);

    const { app, scheduler } = await createServer({ dbPath: ':memory:', port: 8787, startScheduler: false, disableWatchers: true });
    try {
      const imp = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { host: '127.0.0.1:8787' },
        payload: { paths: [repoDir] },
      });
      assert.equal(imp.statusCode, 201);
      const projectId = (imp.json() as { created: Array<{ id: string }> }).created[0].id;

      // Baseline collection
      await scheduler.collectProject(projectId, true);

      const dossier0 = (
        await app.inject({
          method: 'GET',
          url: `/api/projects/${projectId}/dossier`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as {
        project: { summary: string; unreadCount: number; currentBranch: string };
        workSessions: Array<{ commitCount: number }>;
      };
      assert.equal(dossier0.project.summary, 'A local ledger test repo.');
      assert.equal(dossier0.project.unreadCount, 0);
      assert.equal(dossier0.project.currentBranch, 'main');
      assert.equal(dossier0.workSessions.length, 1);
      assert.equal(dossier0.workSessions[0].commitCount, 1);

      // New commit + manifest version/dep change + tag
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        JSON.stringify(
          { name: 'demo', version: '1.1.0', dependencies: { fastify: '^5.0.0', zod: '^3.24.0' } },
          null,
          2,
        ),
      );
      git(repoDir, ['add', 'package.json']);
      git(repoDir, ['commit', '-m', 'add zod dependency']);
      git(repoDir, ['tag', 'v1.1.0']);

      await scheduler.collectProject(projectId, false);

      // Create feature branch with a commit, switch to it, then switch back to main
      git(repoDir, ['checkout', '-b', 'feat/search']);
      fs.writeFileSync(path.join(repoDir, 'search.ts'), 'export const x = 1;\n');
      git(repoDir, ['add', 'search.ts']);
      git(repoDir, ['commit', '-m', 'wip search feature']);
      await scheduler.collectProject(projectId, false);

      git(repoDir, ['checkout', 'main']);
      await scheduler.collectProject(projectId, false);

      const evRes = (
        await app.inject({
          method: 'GET',
          url: `/api/events?project=${projectId}`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { events: Array<{ type: string; title: string }> };

      const types = evRes.events.map((e) => e.type);
      assert.ok(types.includes('version_change'), 'should emit version_change');
      assert.ok(types.includes('dep_added'), 'should emit dep_added');
      assert.ok(types.includes('tag_added'), 'should emit tag_added');
      assert.equal(
        types.filter((t) => t === 'branch_switch').length,
        2,
        'both main->feat and feat->main switches should be recorded',
      );
      assert.ok(!types.includes('head_reset'), 'switching back to main must NOT emit head_reset');

      // Add a pinned progress note and search via FTS5
      const noteRes = await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/notes`,
        headers: { host: '127.0.0.1:8787' },
        payload: { kind: 'progress', content: '完成了核心校验引擎', pinned: true },
      });
      assert.equal(noteRes.statusCode, 201);

      const searchRes = (
        await app.inject({
          method: 'GET',
          url: `/api/search?q=${encodeURIComponent('zod')}`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { groups: Array<{ projectId: string; items: unknown[] }> };
      assert.equal(searchRes.groups.length, 1);
      assert.equal(searchRes.groups[0].projectId, projectId);

      // Rename directory -> path_missing, then repoint -> path_state ok & history preserved
      scheduler.unwatchProject(projectId);
      fs.renameSync(repoDir, renamedDir);
      await scheduler.collectProject(projectId, false);

      const missingDossier = (
        await app.inject({
          method: 'GET',
          url: `/api/projects/${projectId}/dossier`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { project: { pathState: string }; notes: unknown[] };
      assert.equal(missingDossier.project.pathState, 'missing');
      assert.equal(missingDossier.notes.length, 1);

      const repoint = await app.inject({
        method: 'PATCH',
        url: `/api/projects/${projectId}`,
        headers: { host: '127.0.0.1:8787' },
        payload: { path: renamedDir },
      });
      assert.equal(repoint.statusCode, 200);
      assert.equal((repoint.json() as { project: { pathState: string } }).project.pathState, 'ok');

      // Delete project and confirm it disappears cleanly
      const del = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${projectId}`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(del.statusCode, 200);
      const afterDel = (
        await app.inject({
          method: 'GET',
          url: '/api/projects',
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { projects: unknown[] };
      assert.equal(afterDel.projects.length, 0);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(renamedDir, { recursive: true, force: true });
  }
});

test('non-git directory: detects file_change via filetree snapshot', async () => {
  const dir = makeTempDir('ledger-nongit-');
  try {
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'v1');
    const { app, scheduler } = await createServer({ dbPath: ':memory:', port: 8787, startScheduler: false, disableWatchers: true });
    try {
      const imp = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { host: '127.0.0.1:8787' },
        payload: { paths: [dir] },
      });
      const projectId = (imp.json() as { created: Array<{ id: string }> }).created[0].id;
      await scheduler.collectProject(projectId, true);

      fs.writeFileSync(path.join(dir, 'hello.txt'), 'v2-changed');
      fs.writeFileSync(path.join(dir, 'added.txt'), 'new');
      await scheduler.collectProject(projectId, false);

      const evRes = (
        await app.inject({
          method: 'GET',
          url: `/api/events?project=${projectId}`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { events: Array<{ type: string }> };
      assert.ok(evRes.events.some((e) => e.type === 'file_change'));
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('studio launcher: stage/icon update, README read, and process start/stop with URL detection', async () => {
  const dir = makeTempDir('ledger-run-');
  try {
    fs.writeFileSync(path.join(dir, 'README.md'), '# My Tool\n\nHelpful utility.\n');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'my-tool', scripts: { dev: 'echo "ready on http://127.0.0.1:4321" && sleep 5' } }),
    );
    const { app } = await createServer({ dbPath: ':memory:', port: 8787, startScheduler: false, disableWatchers: true });
    try {
      const imp = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { host: '127.0.0.1:8787' },
        payload: { paths: [dir] },
      });
      const created = (imp.json() as { created: Array<{ id: string; detectedRunCommand: string }> }).created[0];
      assert.equal(created.detectedRunCommand, 'npm run dev');

      const patch = await app.inject({
        method: 'PATCH',
        url: `/api/projects/${created.id}`,
        headers: { host: '127.0.0.1:8787' },
        payload: { stage: 'ready', icon: '🎯', accent: 'emerald' },
      });
      assert.equal(patch.statusCode, 200);
      const patched = (patch.json() as { project: { stage: string; icon: string; accent: string } }).project;
      assert.equal(patched.stage, 'ready');
      assert.equal(patched.icon, '🎯');
      assert.equal(patched.accent, 'emerald');

      const readmeRes = (
        await app.inject({
          method: 'GET',
          url: `/api/projects/${created.id}/readme`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { readme: { file: string; content: string } };
      assert.equal(readmeRes.readme.file, 'README.md');
      assert.ok(readmeRes.readme.content.includes('Helpful utility'));

      const runRes = await app.inject({
        method: 'POST',
        url: `/api/projects/${created.id}/run`,
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      assert.equal(runRes.statusCode, 200);

      // Poll briefly for stdout to emit URL
      let logsRes: { runtime: { running: boolean; url: string | null } } = {
        runtime: { running: false, url: null },
      };
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 100));
        logsRes = (
          await app.inject({
            method: 'GET',
            url: `/api/projects/${created.id}/logs`,
            headers: { host: '127.0.0.1:8787' },
          })
        ).json() as { runtime: { running: boolean; url: string | null } };
        if (logsRes.runtime.url) break;
      }
      assert.equal(logsRes.runtime.running, true);
      assert.equal(logsRes.runtime.url, 'http://127.0.0.1:4321');

      const stopRes = await app.inject({
        method: 'POST',
        url: `/api/projects/${created.id}/stop`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(stopRes.statusCode, 200);
      assert.equal((stopRes.json() as { runtime: { running: boolean } }).runtime.running, false);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gallery v2: cover upload/read/delete, env key-only inspect, heuristic analyze, and repo/deploy/commands patch', async () => {
  const dir = makeTempDir('ledger-v2-');
  try {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['remote', 'add', 'origin', 'git@github.com:whathegithub/demo-tool.git']);
    fs.writeFileSync(
      path.join(dir, 'README.md'),
      '# Demo Tool\n\nA fast local workbench for testing AI workflows.\n',
    );
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'demo-tool',
          version: '0.2.0',
          scripts: { dev: 'vite', build: 'vite build', test: 'node --test' },
          dependencies: { react: '^19.0.0', fastify: '^5.0.0' },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(path.join(dir, '.env.example'), 'OPENAI_API_KEY=\nPORT=\n');
    fs.writeFileSync(
      path.join(dir, '.env'),
      'OPENAI_API_KEY=sk-super-secret-value-99999\nDATABASE_URL=postgres://admin:topsecret@localhost/db\n',
    );

    const { app } = await createServer({
      dbPath: ':memory:',
      port: 8787,
      startScheduler: false,
      disableWatchers: true,
    });
    try {
      // Import auto-detects git remote URL
      const imp = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: { host: '127.0.0.1:8787' },
        payload: { paths: [dir] },
      });
      assert.equal(imp.statusCode, 201);
      const created = (
        imp.json() as {
          created: Array<{
            id: string;
            coverUrl: string | null;
            repoUrl: string | null;
            deployUrl: string | null;
            commands: Array<{ label: string; command: string }>;
            aiProfile: unknown;
          }>;
        }
      ).created[0];
      assert.equal(created.coverUrl, null);
      assert.equal(created.repoUrl, 'https://github.com/whathegithub/demo-tool');
      assert.equal(created.deployUrl, null);
      assert.deepEqual(created.commands, []);
      assert.equal(created.aiProfile, null);

      // Cover: 404 before upload
      const coverMissing = await app.inject({
        method: 'GET',
        url: `/api/projects/${created.id}/cover`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(coverMissing.statusCode, 404);

      // Cover: reject invalid MIME
      const badCover = await app.inject({
        method: 'POST',
        url: `/api/projects/${created.id}/cover`,
        headers: { host: '127.0.0.1:8787' },
        payload: { dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
      });
      assert.equal(badCover.statusCode, 400);

      // Cover: upload valid 1x1 PNG, read back, then delete
      const tinyPng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const uploadRes = await app.inject({
        method: 'POST',
        url: `/api/projects/${created.id}/cover`,
        headers: { host: '127.0.0.1:8787' },
        payload: { dataUrl: tinyPng },
      });
      assert.equal(uploadRes.statusCode, 200);
      const { coverUrl } = uploadRes.json() as { coverUrl: string };
      assert.ok(coverUrl.startsWith(`/api/projects/${created.id}/cover?v=`));

      const readCover = await app.inject({
        method: 'GET',
        url: `/api/projects/${created.id}/cover`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(readCover.statusCode, 200);
      assert.equal(readCover.headers['content-type'], 'image/png');
      assert.ok(String(readCover.headers['cache-control']).includes('immutable'));
      assert.ok(readCover.rawPayload.length > 0);

      const delCover = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${created.id}/cover`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(delCover.statusCode, 200);

      const coverAfterDel = await app.inject({
        method: 'GET',
        url: `/api/projects/${created.id}/cover`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(coverAfterDel.statusCode, 404);

      // Capture rejects non-localhost URLs
      const badCapture = await app.inject({
        method: 'POST',
        url: `/api/projects/${created.id}/capture`,
        headers: { host: '127.0.0.1:8787' },
        payload: { url: 'https://example.com' },
      });
      assert.equal(badCapture.statusCode, 400);

      // Inspect: returns env keys (never values!), detected commands, and git remote URL
      const inspectRes = await app.inject({
        method: 'GET',
        url: `/api/projects/${created.id}/inspect`,
        headers: { host: '127.0.0.1:8787' },
      });
      assert.equal(inspectRes.statusCode, 200);
      assert.ok(!inspectRes.body.includes('sk-super-secret-value-99999'), 'must NEVER leak .env secret values');
      assert.ok(!inspectRes.body.includes('topsecret'), 'must NEVER leak .env secret values');

      const inspectData = inspectRes.json() as {
        envKeys: Array<{ key: string; filled: boolean; source: string }>;
        detectedCommands: Array<{ label: string; command: string }>;
        externalPorts: unknown[];
        detectedRepoUrl: string | null;
      };
      const apiKeyEntry = inspectData.envKeys.find((e) => e.key === 'OPENAI_API_KEY');
      const portEntry = inspectData.envKeys.find((e) => e.key === 'PORT');
      const dbEntry = inspectData.envKeys.find((e) => e.key === 'DATABASE_URL');
      assert.equal(apiKeyEntry?.filled, true);
      assert.equal(portEntry?.filled, false);
      assert.equal(dbEntry?.filled, true);
      assert.ok(inspectData.detectedCommands.some((c) => c.command.includes('dev')));
      assert.equal(inspectData.detectedRepoUrl, 'https://github.com/whathegithub/demo-tool');

      // Heuristic analyze (LLM disabled by default)
      const analyzeRes = await app.inject({
        method: 'POST',
        url: `/api/projects/${created.id}/analyze`,
        headers: { host: '127.0.0.1:8787' },
        payload: {},
      });
      assert.equal(analyzeRes.statusCode, 200);
      const analyzed = analyzeRes.json() as {
        analysis: {
          summary: string;
          features: string[];
          runCommand: string | null;
          source: string;
          analyzedAt: number;
        };
        project: {
          summary: string | null;
          runCommand: string | null;
          aiProfile: { source: string; features: string[] } | null;
        };
      };
      assert.equal(analyzed.analysis.source, 'heuristic');
      assert.ok(analyzed.analysis.summary.length > 0);
      assert.ok(analyzed.analysis.features.length >= 1);
      assert.equal(analyzed.project.aiProfile?.source, 'heuristic');
      assert.equal(analyzed.project.summary, analyzed.analysis.summary);
      assert.equal(analyzed.project.runCommand, analyzed.analysis.runCommand);

      // Patch repoUrl, deployUrl, and custom commands
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/projects/${created.id}`,
        headers: { host: '127.0.0.1:8787' },
        payload: {
          repoUrl: 'https://github.com/whathegithub/AI-Center',
          deployUrl: 'https://ai-center.example.dev',
          commands: [
            { label: 'Dev', command: 'npm run dev' },
            { label: 'Test', command: 'npm test' },
          ],
        },
      });
      assert.equal(patchRes.statusCode, 200);
      const patched = (
        patchRes.json() as {
          project: {
            repoUrl: string | null;
            deployUrl: string | null;
            commands: Array<{ label: string; command: string }>;
          };
        }
      ).project;
      assert.equal(patched.repoUrl, 'https://github.com/whathegithub/AI-Center');
      assert.equal(patched.deployUrl, 'https://ai-center.example.dev');
      assert.deepEqual(patched.commands, [
        { label: 'Dev', command: 'npm run dev' },
        { label: 'Test', command: 'npm test' },
      ]);
    } finally {
      await app.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

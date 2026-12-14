import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from './index.js';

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

      // Give stdout a brief moment to emit URL
      await new Promise((r) => setTimeout(r, 250));
      const logsRes = (
        await app.inject({
          method: 'GET',
          url: `/api/projects/${created.id}/logs`,
          headers: { host: '127.0.0.1:8787' },
        })
      ).json() as { runtime: { running: boolean; url: string | null } };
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

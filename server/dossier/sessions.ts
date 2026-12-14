import type { AppSettings } from '../config.js';
import type { SqliteAdapter } from '../db/index.js';
import type { EventRow, WorkSessionMetrics, WorkSessionRow } from '../types.js';

function formatTsRange(startedAt: number, endedAt: number | null): string {
  const s = new Date(startedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${s.getFullYear()}-${pad(s.getMonth() + 1)}-${pad(s.getDate())}`;
  const startTime = `${pad(s.getHours())}:${pad(s.getMinutes())}`;
  if (!endedAt || endedAt === startedAt) {
    return `${datePart} ${startTime}`;
  }
  const e = new Date(endedAt);
  const endTime = `${pad(e.getHours())}:${pad(e.getMinutes())}`;
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();
  if (sameDay) {
    return `${datePart} ${startTime}–${endTime}`;
  }
  return `${datePart} ${startTime} – ${e.getMonth() + 1}-${pad(e.getDate())} ${endTime}`;
}

export function formatSessionSummary(
  startedAt: number,
  endedAt: number | null,
  commitCount: number,
  fileCount: number,
  metrics: WorkSessionMetrics,
  eventCount: number,
): string {
  const parts: string[] = [formatTsRange(startedAt, endedAt)];
  if (commitCount > 0) parts.push(`${commitCount} 个提交`);
  if (metrics.topDirs.length > 0) {
    parts.push(`涉及 ${metrics.topDirs.slice(0, 3).join('、')}`);
  } else if (fileCount > 0) {
    parts.push(`变更 ${fileCount} 个文件`);
  }
  const depOps: string[] = [];
  if (metrics.depAdded > 0) depOps.push(`新增 ${metrics.depAdded}`);
  if (metrics.depChanged > 0) depOps.push(`升级 ${metrics.depChanged}`);
  if (metrics.depRemoved > 0) depOps.push(`移除 ${metrics.depRemoved}`);
  if (depOps.length > 0) {
    parts.push(`依赖 ${depOps.join('/')}`);
  }
  if (metrics.versionChanges.length > 0) {
    parts.push(`版本 ${metrics.versionChanges[metrics.versionChanges.length - 1]}`);
  }
  if (metrics.tagsAdded.length > 0) {
    parts.push(`标签 ${metrics.tagsAdded.join('、')}`);
  }
  if (parts.length === 1) {
    parts.push(`${eventCount} 条动态`);
  }
  return parts.join(' · ');
}

function extractTopDir(filePath: string): string {
  const cleaned = filePath.replace(/^\/+/, '');
  const segs = cleaned.split('/');
  if (segs.length >= 2) {
    return `${segs[0]}/${segs[1]}`;
  }
  return segs[0] || cleaned;
}

function computeClusterStats(events: EventRow[]): {
  commitCount: number;
  fileCount: number;
  metrics: WorkSessionMetrics;
} {
  let commitCount = 0;
  const touchedFiles = new Set<string>();
  const dirCounts = new Map<string, number>();
  let depAdded = 0;
  let depRemoved = 0;
  let depChanged = 0;
  const versionChanges: string[] = [];
  const tagsAdded: string[] = [];

  for (const ev of events) {
    let payload: Record<string, unknown> = {};
    if (ev.payload) {
      try {
        payload = JSON.parse(ev.payload) as Record<string, unknown>;
      } catch {
        payload = {};
      }
    }

    if (ev.type === 'commit') {
      if (typeof payload.overflow === 'number') {
        commitCount += payload.overflow;
      } else {
        commitCount += 1;
      }
      if (Array.isArray(payload.files)) {
        for (const f of payload.files) {
          if (typeof f === 'string') {
            touchedFiles.add(f);
            const dir = extractTopDir(f);
            dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
          }
        }
      }
    } else if (ev.type === 'worktree_change' || ev.type === 'file_change') {
      for (const key of ['added', 'modified', 'deleted'] as const) {
        const list = payload[key];
        if (Array.isArray(list)) {
          for (const f of list) {
            if (typeof f === 'string') {
              touchedFiles.add(f);
              const dir = extractTopDir(f);
              dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
            }
          }
        }
      }
    } else if (ev.type === 'dep_added') {
      depAdded++;
    } else if (ev.type === 'dep_removed') {
      depRemoved++;
    } else if (ev.type === 'dep_changed') {
      depChanged++;
    } else if (ev.type === 'version_change' && typeof payload.to === 'string') {
      versionChanges.push(payload.to);
    } else if (ev.type === 'tag_added' && typeof payload.name === 'string') {
      tagsAdded.push(payload.name);
    }
  }

  const topDirs = [...dirCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([d]) => d);

  return {
    commitCount,
    fileCount: touchedFiles.size,
    metrics: { topDirs, depAdded, depRemoved, depChanged, versionChanges, tagsAdded },
  };
}

export function recomputeWorkSessions(
  db: SqliteAdapter,
  projectId: string,
  sessionGapMinutes: number,
  now = Date.now(),
): void {
  const gapMs = Math.max(1, sessionGapMinutes) * 60_000;
  const events = db.all<EventRow>(
    'SELECT * FROM events WHERE project_id = ? ORDER BY occurred_at ASC, id ASC',
    projectId,
  );
  if (events.length === 0) return;

  // Preserve manually edited summaries keyed by started_at
  const existingEdited = db.all<WorkSessionRow>(
    'SELECT * FROM work_sessions WHERE project_id = ? AND edited = 1',
    projectId,
  );
  const editedByStart = new Map<number, string>();
  for (const row of existingEdited) {
    if (row.summary) editedByStart.set(row.started_at, row.summary);
  }

  const clusters: EventRow[][] = [];
  let current: EventRow[] = [];

  for (const ev of events) {
    if (current.length === 0) {
      current.push(ev);
    } else {
      const prev = current[current.length - 1];
      if (ev.occurred_at - prev.occurred_at > gapMs) {
        clusters.push(current);
        current = [ev];
      } else {
        current.push(ev);
      }
    }
  }
  if (current.length > 0) clusters.push(current);

  db.transaction(() => {
    db.run('UPDATE events SET work_session_id = NULL WHERE project_id = ?', projectId);
    db.run('DELETE FROM work_sessions WHERE project_id = ?', projectId);

    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i];
      const startedAt = cluster[0].occurred_at;
      const lastOccurred = cluster[cluster.length - 1].occurred_at;
      const isLast = i === clusters.length - 1;
      const shouldSeal = !isLast || now - lastOccurred > gapMs;
      const endedAt = shouldSeal ? lastOccurred : null;

      const { commitCount, fileCount, metrics } = computeClusterStats(cluster);
      const editedSummary = editedByStart.get(startedAt);
      const summary =
        editedSummary ??
        formatSessionSummary(startedAt, endedAt ?? lastOccurred, commitCount, fileCount, metrics, cluster.length);

      const res = db.run(
        `INSERT INTO work_sessions (project_id, started_at, ended_at, commit_count, file_count, metrics, summary, edited)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        projectId,
        startedAt,
        endedAt,
        commitCount,
        fileCount,
        JSON.stringify(metrics),
        summary,
        editedSummary ? 1 : 0,
      );

      const sessionId = res.lastInsertRowid;
      for (const ev of cluster) {
        db.run('UPDATE events SET work_session_id = ? WHERE id = ?', sessionId, ev.id);
      }
    }
  });
}

export function sealInactiveSessions(db: SqliteAdapter, sessionGapMinutes: number, now = Date.now()): number {
  const gapMs = Math.max(1, sessionGapMinutes) * 60_000;
  const openSessions = db.all<WorkSessionRow>(
    'SELECT * FROM work_sessions WHERE ended_at IS NULL',
  );
  let sealed = 0;

  for (const session of openSessions) {
    const latest = db.get<{ max_ts: number | null; cnt: number }>(
      'SELECT MAX(occurred_at) AS max_ts, COUNT(*) AS cnt FROM events WHERE work_session_id = ?',
      session.id,
    );
    const lastTs = latest?.max_ts ?? session.started_at;
    if (now - lastTs > gapMs) {
      let metrics: WorkSessionMetrics = {
        topDirs: [],
        depAdded: 0,
        depRemoved: 0,
        depChanged: 0,
        versionChanges: [],
        tagsAdded: [],
      };
      if (session.metrics) {
        try {
          metrics = JSON.parse(session.metrics) as WorkSessionMetrics;
        } catch {
          // ignore
        }
      }
      const nextSummary =
        session.edited === 1 && session.summary
          ? session.summary
          : formatSessionSummary(
              session.started_at,
              lastTs,
              session.commit_count,
              session.file_count,
              metrics,
              latest?.cnt ?? 0,
            );
      db.run(
        'UPDATE work_sessions SET ended_at = ?, summary = ? WHERE id = ?',
        lastTs,
        nextSummary,
        session.id,
      );
      sealed++;
    }
  }

  return sealed;
}

export async function generateLlmSessionSummary(
  settings: AppSettings,
  structuredSummary: string,
  eventTitles: string[],
): Promise<string | null> {
  if (!settings.llmSummaryEnabled || !settings.llmApiUrl || !settings.llmModel) {
    return null;
  }
  try {
    const res = await fetch(settings.llmApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.llmApiKey ? { Authorization: `Bearer ${settings.llmApiKey}` } : {}),
      },
      body: JSON.stringify({
        model: settings.llmModel,
        messages: [
          {
            role: 'system',
            content: '你是研发进展助手。请根据给定的结构化工作片段与事件标题，用一句简洁中文（不超过 80 字）总结本阶段完成了什么，不要编造信息。',
          },
          {
            role: 'user',
            content: `结构化摘要：${structuredSummary}\n事件列表：\n${eventTitles.slice(0, 30).join('\n')}`,
          },
        ],
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    return content || null;
  } catch {
    return null;
  }
}

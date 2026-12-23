import type { SqliteAdapter } from './adapter.js';

function ensureColumn(db: SqliteAdapter, table: string, column: string, definition: string): void {
  const cols = db.all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function runMigrations(db: SqliteAdapter): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS projects (
      id             TEXT PRIMARY KEY,
      path           TEXT NOT NULL,
      path_key       TEXT UNIQUE NOT NULL,
      name           TEXT NOT NULL,
      summary        TEXT,
      summary_source TEXT,
      stack          TEXT,
      status         TEXT NOT NULL DEFAULT 'active',
      stage          TEXT NOT NULL DEFAULT 'wip',
      icon           TEXT,
      accent         TEXT,
      run_command      TEXT,
      preview_url      TEXT,
      cover_updated_at INTEGER,
      repo_url         TEXT,
      deploy_url       TEXT,
      commands         TEXT,
      ai_profile       TEXT,
      path_state       TEXT NOT NULL DEFAULT 'ok',
      pinned         INTEGER NOT NULL DEFAULT 0,
      tags           TEXT,
      last_seen_at   INTEGER,
      last_active_at INTEGER,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      collector  TEXT NOT NULL,
      taken_at   INTEGER NOT NULL,
      payload    TEXT NOT NULL,
      PRIMARY KEY (project_id, collector)
    );

    CREATE TABLE IF NOT EXISTS work_sessions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      started_at    INTEGER NOT NULL,
      ended_at      INTEGER,
      commit_count  INTEGER NOT NULL DEFAULT 0,
      file_count    INTEGER NOT NULL DEFAULT 0,
      metrics       TEXT,
      summary       TEXT,
      edited        INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      type            TEXT NOT NULL,
      dedupe_key      TEXT NOT NULL,
      occurred_at     INTEGER NOT NULL,
      detected_at     INTEGER NOT NULL,
      backfill        INTEGER NOT NULL DEFAULT 0,
      title           TEXT NOT NULL,
      payload         TEXT,
      work_session_id INTEGER REFERENCES work_sessions(id) ON DELETE SET NULL,
      UNIQUE(project_id, dedupe_key)
    );

    CREATE TABLE IF NOT EXISTS notes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL,
      content    TEXT NOT NULL,
      pinned     INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roots (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      path       TEXT UNIQUE NOT NULL,
      depth      INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_unseen
      ON events(project_id, backfill, detected_at);
    CREATE INDEX IF NOT EXISTS idx_events_timeline
      ON events(project_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_events_session
      ON events(work_session_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_project
      ON work_sessions(project_id, started_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_single_pinned_progress
      ON notes(project_id) WHERE kind = 'progress' AND pinned = 1;

    CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
      entity_type UNINDEXED,
      entity_id UNINDEXED,
      project_id UNINDEXED,
      occurred_at UNINDEXED,
      content,
      tokenize = 'unicode61'
    );
  `);

  // Seamless upgrade for databases created before the Studio Shelf redesign
  ensureColumn(db, 'projects', 'stage', "TEXT NOT NULL DEFAULT 'wip'");
  ensureColumn(db, 'projects', 'icon', 'TEXT');
  ensureColumn(db, 'projects', 'accent', 'TEXT');
  ensureColumn(db, 'projects', 'run_command', 'TEXT');
  ensureColumn(db, 'projects', 'preview_url', 'TEXT');
  ensureColumn(db, 'projects', 'cover_updated_at', 'INTEGER');
  ensureColumn(db, 'projects', 'repo_url', 'TEXT');
  ensureColumn(db, 'projects', 'deploy_url', 'TEXT');
  ensureColumn(db, 'projects', 'commands', 'TEXT');
  ensureColumn(db, 'projects', 'ai_profile', 'TEXT');
  ensureColumn(db, 'projects', 'config_board', 'TEXT');
}

export function upsertSearchEntry(
  db: SqliteAdapter,
  entityType: 'project' | 'event' | 'note',
  entityId: string,
  projectId: string,
  occurredAt: number,
  content: string,
): void {
  db.run(
    'DELETE FROM search_index WHERE entity_type = ? AND entity_id = ?',
    entityType,
    entityId,
  );
  const trimmed = content.trim();
  if (!trimmed) return;
  db.run(
    'INSERT INTO search_index (entity_type, entity_id, project_id, occurred_at, content) VALUES (?, ?, ?, ?, ?)',
    entityType,
    entityId,
    projectId,
    occurredAt,
    trimmed,
  );
}

export function deleteProjectSearchEntries(db: SqliteAdapter, projectId: string): void {
  db.run('DELETE FROM search_index WHERE project_id = ?', projectId);
}

export function deleteSearchEntry(
  db: SqliteAdapter,
  entityType: 'project' | 'event' | 'note',
  entityId: string,
): void {
  db.run(
    'DELETE FROM search_index WHERE entity_type = ? AND entity_id = ?',
    entityType,
    entityId,
  );
}

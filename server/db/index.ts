import { DB_PATH, DEFAULT_SETTINGS, type AppSettings } from '../config.js';
import { openSqlite, type SqliteAdapter } from './adapter.js';
import { runMigrations } from './schema.js';

export function createDatabase(dbPath = DB_PATH): SqliteAdapter {
  const db = openSqlite(dbPath);
  runMigrations(db);
  return db;
}

export function loadSettings(db: SqliteAdapter): AppSettings {
  const rows = db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const result: AppSettings = { ...DEFAULT_SETTINGS, ignores: [...DEFAULT_SETTINGS.ignores] };

  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof AppSettings>) {
    const raw = map.get(key);
    if (raw === undefined) continue;
    try {
      const parsed = JSON.parse(raw);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (result as any)[key] = parsed;
    } catch {
      // ignore malformed setting
    }
  }
  return result;
}

export function saveSettings(db: SqliteAdapter, patch: Partial<AppSettings>): AppSettings {
  db.transaction(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      db.run(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        key,
        JSON.stringify(value),
      );
    }
  });
  return loadSettings(db);
}

export type { SqliteAdapter };

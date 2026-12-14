import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqliteAdapter {
  readonly driver: 'better-sqlite3' | 'node:sqlite';
  exec(sql: string): void;
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  run(sql: string, ...params: unknown[]): RunResult;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export function openSqlite(dbPath: string): SqliteAdapter {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const BetterSqlite3 = require('better-sqlite3') as any;
    const db = new BetterSqlite3(dbPath);
    return {
      driver: 'better-sqlite3',
      exec(sql: string) {
        db.exec(sql);
      },
      get<T>(sql: string, ...params: unknown[]): T | undefined {
        return db.prepare(sql).get(...params) as T | undefined;
      },
      all<T>(sql: string, ...params: unknown[]): T[] {
        return db.prepare(sql).all(...params) as T[];
      },
      run(sql: string, ...params: unknown[]): RunResult {
        const res = db.prepare(sql).run(...params);
        return {
          changes: Number(res.changes ?? 0),
          lastInsertRowid: Number(res.lastInsertRowid ?? 0),
        };
      },
      transaction<T>(fn: () => T): T {
        return db.transaction(fn)();
      },
      close() {
        db.close();
      },
    };
  } catch {
    // Fallback to Node 22 built-in node:sqlite
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { DatabaseSync } = require('node:sqlite') as any;
    const db = new DatabaseSync(dbPath);
    let inTx = false;
    return {
      driver: 'node:sqlite',
      exec(sql: string) {
        db.exec(sql);
      },
      get<T>(sql: string, ...params: unknown[]): T | undefined {
        return db.prepare(sql).get(...params) as T | undefined;
      },
      all<T>(sql: string, ...params: unknown[]): T[] {
        return db.prepare(sql).all(...params) as T[];
      },
      run(sql: string, ...params: unknown[]): RunResult {
        const res = db.prepare(sql).run(...params);
        return {
          changes: Number(res.changes ?? 0),
          lastInsertRowid: Number(res.lastInsertRowid ?? 0),
        };
      },
      transaction<T>(fn: () => T): T {
        if (inTx) {
          return fn();
        }
        inTx = true;
        db.exec('BEGIN');
        try {
          const result = fn();
          db.exec('COMMIT');
          inTx = false;
          return result;
        } catch (err) {
          inTx = false;
          try {
            db.exec('ROLLBACK');
          } catch {
            // ignore rollback error
          }
          throw err;
        }
      },
      close() {
        db.close();
      },
    };
  }
}

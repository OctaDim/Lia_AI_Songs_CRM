import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const sqlite = new DatabaseSync(path);
  try {
    sqlite.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        creation_key TEXT NOT NULL UNIQUE,
        client_id INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 0,
        data TEXT NOT NULL,
        panel_id INTEGER,
        client TEXT,
        summary_id INTEGER,
        files_sent INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER,
        lease_until INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS applications_client ON applications (client_id, id);
      CREATE INDEX IF NOT EXISTS applications_delivery ON applications (due_at, lease_until);
      CREATE TABLE IF NOT EXISTS reply_routes (
        key TEXT PRIMARY KEY,
        order_id INTEGER NOT NULL,
        target_id INTEGER NOT NULL,
        side TEXT NOT NULL
      );
    `);
  } catch (error) {
    sqlite.close();
    throw error;
  }

  return {
    async get(sql, params) { return sqlite.prepare(sql).get(params); },
    async all(sql, params) { return sqlite.prepare(sql).all(params); },
    async run(sql, params) { return { rowsAffected: sqlite.prepare(sql).run(params).changes }; },
    close() { sqlite.close(); },
  };
}

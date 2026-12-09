import { sqlite } from "./connection.js";

export function hasMigration(key: string) {
  const row = sqlite.prepare("SELECT key FROM schema_migrations WHERE key = ?").get(key);
  return Boolean(row);
}

export function markMigration(key: string) {
  sqlite
    .prepare("INSERT OR REPLACE INTO schema_migrations (key, applied_at) VALUES (?, ?)")
    .run(key, new Date().toISOString());
}

export function ensureColumn(table: string, column: string, definition: string) {
  const columns = tableColumns(table);
  if (!columns.some((c) => c.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function tableColumns(table: string) {
  return sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
}

export function hasTable(table: string) {
  const row = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return Boolean(row);
}

export function hasColumn(table: string, column: string) {
  return tableColumns(table).some((c) => c.name === column);
}

export function indexList(table: string) {
  return sqlite.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number }>;
}

export function indexColumns(indexName: string) {
  return (sqlite.prepare(`PRAGMA index_info(${indexName})`).all() as Array<{ name: string }>).map((row) => row.name);
}

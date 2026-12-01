import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_GROUP_ID, type WatchGroup } from "../../engine/src/domain.ts";
import type { GroupStore } from "../../engine/src/ports.ts";

export function openGroupStore(path: string): GroupStore & { close(): void } {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS watch_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      ) STRICT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    listGroups() {
      return db.prepare("SELECT id, name FROM watch_groups ORDER BY rowid").all().map((row) => ({
        id: String(row.id),
        name: String(row.name),
        orderedStockIds: [],
        isDefault: row.id === DEFAULT_GROUP_ID,
      }));
    },
    createGroup(name, id = randomUUID()): WatchGroup {
      db.prepare("INSERT INTO watch_groups (id, name) VALUES (?, ?)").run(id, name);
      return { id, name, orderedStockIds: [], isDefault: id === DEFAULT_GROUP_ID };
    },
    renameGroup(id, name) {
      return db.prepare("UPDATE watch_groups SET name = ? WHERE id = ?").run(name, id).changes > 0;
    },
    deleteGroup(id) {
      return db.prepare("DELETE FROM watch_groups WHERE id = ?").run(id).changes > 0;
    },
    close() { db.close(); },
  };
}

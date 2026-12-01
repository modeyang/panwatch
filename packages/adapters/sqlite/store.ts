import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_GROUP_ID, type FeedMode, type Stock, type WatchGroup } from "../../engine/src/domain.ts";
import type { GroupStore, QuoteStore, StoredQuote } from "../../engine/src/ports.ts";

export function openGroupStore(path: string): GroupStore & QuoteStore & { close(): void } {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS watch_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS stocks (
        id TEXT PRIMARY KEY,
        exchange TEXT NOT NULL CHECK (exchange IN ('SSE', 'SZSE')),
        code TEXT NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^0-9]*'),
        name TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'invalid')),
        UNIQUE (exchange, code)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS watch_group_items (
        group_id TEXT NOT NULL REFERENCES watch_groups(id) ON DELETE CASCADE,
        stock_id TEXT NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        PRIMARY KEY (group_id, stock_id),
        UNIQUE (group_id, position)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS latest_quotes (
        stock_id TEXT PRIMARY KEY REFERENCES stocks(id) ON DELETE CASCADE,
        last INTEGER,
        change_bps INTEGER,
        as_of_ms INTEGER,
        received_at_ms INTEGER NOT NULL,
        source_id TEXT NOT NULL,
        feed_mode TEXT NOT NULL CHECK (feed_mode IN ('current', 'delayed', 'unknown'))
      ) STRICT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    listGroups() {
      return db.prepare("SELECT id, name FROM watch_groups ORDER BY rowid").all().map((row: Record<string, unknown>) => ({
        id: String(row.id),
        name: String(row.name),
        orderedStockIds: db.prepare("SELECT stock_id FROM watch_group_items WHERE group_id = ? ORDER BY position").all(row.id as string).map((item: Record<string, unknown>) => String(item.stock_id)),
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
      db.exec("BEGIN");
      try {
        const deleted = db.prepare("DELETE FROM watch_groups WHERE id = ?").run(id).changes > 0;
        db.prepare("DELETE FROM stocks WHERE id NOT IN (SELECT stock_id FROM watch_group_items)").run();
        db.exec("COMMIT");
        return deleted;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listStocks(): Stock[] {
      return db.prepare("SELECT id, exchange, code, name, status FROM stocks ORDER BY rowid").all().map((row: Record<string, unknown>) => ({
        id: String(row.id), exchange: row.exchange as Stock["exchange"], code: String(row.code),
        name: row.name === null ? null : String(row.name), status: row.status as Stock["status"],
      }));
    },
    addStock(groupId, stock) {
      db.exec("BEGIN");
      try {
        db.prepare("INSERT OR IGNORE INTO stocks (id, exchange, code, name, status) VALUES (?, ?, ?, ?, ?)")
          .run(stock.id, stock.exchange, stock.code, stock.name, stock.status);
        const position = db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS position FROM watch_group_items WHERE group_id = ?").get(groupId)?.position;
        db.prepare("INSERT INTO watch_group_items (group_id, stock_id, position) VALUES (?, ?, ?)").run(groupId, stock.id, Number(position));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    removeStock(groupId, stockId) {      db.exec("BEGIN");
      try {
        const removed = db.prepare("DELETE FROM watch_group_items WHERE group_id = ? AND stock_id = ?").run(groupId, stockId).changes > 0;
        if (removed) {
          db.prepare("DELETE FROM stocks WHERE id = ? AND NOT EXISTS (SELECT 1 FROM watch_group_items WHERE stock_id = ?)").run(stockId, stockId);
          const rows = db.prepare("SELECT stock_id FROM watch_group_items WHERE group_id = ? ORDER BY position").all(groupId);
          const updatePosition = db.prepare("UPDATE watch_group_items SET position = ? WHERE group_id = ? AND stock_id = ?");
          rows.forEach((row: Record<string, unknown>, index: number) => updatePosition.run(index, groupId, row.stock_id as string));
        }
        db.exec("COMMIT");
        return removed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listQuotes(): StoredQuote[] {
      return db.prepare("SELECT stock_id, last, change_bps, as_of_ms, received_at_ms, source_id, feed_mode FROM latest_quotes").all().map((row: Record<string, unknown>) => ({
        stockId: String(row.stock_id),
        last: row.last === null ? null : Number(row.last),
        changeBps: row.change_bps === null ? null : Number(row.change_bps),
        asOfMs: row.as_of_ms === null ? null : Number(row.as_of_ms),
        receivedAtMs: Number(row.received_at_ms),
        sourceId: String(row.source_id),
        feedMode: row.feed_mode as FeedMode,
      }));
    },
    saveQuote(quote) {
      db.prepare(`INSERT INTO latest_quotes (stock_id, last, change_bps, as_of_ms, received_at_ms, source_id, feed_mode) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (stock_id) DO UPDATE SET last = excluded.last, change_bps = excluded.change_bps, as_of_ms = excluded.as_of_ms,
          received_at_ms = excluded.received_at_ms, source_id = excluded.source_id, feed_mode = excluded.feed_mode`)
        .run(quote.stockId, quote.last, quote.changeBps, quote.asOfMs, quote.receivedAtMs, quote.sourceId, quote.feedMode);
    },
    updateStock(stock) {
      return db.prepare("UPDATE stocks SET name = ?, status = ? WHERE id = ?").run(stock.name, stock.status, stock.id).changes > 0;
    },
    close() { db.close(); },
  };
}

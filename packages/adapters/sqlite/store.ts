import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_GROUP_ID, type AlertEvent, type AlertRule, type FeedMode, type Stock, type WatchGroup } from "../../engine/src/domain.ts";
import type { AlertStore, BarStore, GroupStore, QuoteStore, StoredQuote } from "../../engine/src/ports.ts";

const BAR_RETENTION_DAYS = 730;
const MAX_BARS = 30_000;
const DAY_MS = 86_400_000;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function openGroupStore(path: string): GroupStore & QuoteStore & BarStore & AlertStore & { transaction<T>(work: () => T): T; close(): void } {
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
      CREATE TABLE IF NOT EXISTS bars (
        stock_id TEXT NOT NULL, trade_date TEXT NOT NULL, adjustment TEXT NOT NULL,
        open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL,
        volume_shares INTEGER, source_id TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
        PRIMARY KEY (stock_id, trade_date, adjustment, source_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bar_coverage (
        stock_id TEXT NOT NULL, source_id TEXT NOT NULL, adjustment TEXT NOT NULL,
        from_date TEXT NOT NULL, to_date TEXT NOT NULL,
        PRIMARY KEY (stock_id, source_id, adjustment, from_date, to_date)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS alert_rules (
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, stock_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('price', 'changeBps')),
        direction TEXT NOT NULL CHECK (direction IN ('up', 'down')),
        threshold INTEGER NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS alert_baselines (
        rule_id TEXT PRIMARY KEY, version INTEGER NOT NULL, value INTEGER NOT NULL, as_of_ms INTEGER NOT NULL,
        source_id TEXT NOT NULL, session_start_ms INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS alert_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL,
        stock_id TEXT NOT NULL, kind TEXT NOT NULL, quote_at_ms INTEGER NOT NULL,
        observed_value INTEGER NOT NULL, threshold INTEGER NOT NULL, direction TEXT NOT NULL,
        source_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
        feed_mode TEXT NOT NULL DEFAULT 'unknown' CHECK (feed_mode IN ('current', 'delayed', 'unknown')),
        UNIQUE (rule_id, rule_version, source_id, quote_at_ms)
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
      DELETE FROM alert_baselines;
    `);
    if (!db.prepare("PRAGMA table_info(alert_events)").all().some((column: Record<string, unknown>) => column.name === "feed_mode")) {
      db.exec("ALTER TABLE alert_events ADD COLUMN feed_mode TEXT NOT NULL DEFAULT 'unknown' CHECK (feed_mode IN ('current', 'delayed', 'unknown'))");
    }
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
        db.prepare("DELETE FROM alert_baselines WHERE rule_id IN (SELECT id FROM alert_rules WHERE stock_id NOT IN (SELECT stock_id FROM watch_group_items))").run();
        db.prepare("UPDATE alert_rules SET enabled = 0, version = version + 1 WHERE enabled = 1 AND stock_id NOT IN (SELECT stock_id FROM watch_group_items)").run();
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
          db.prepare("DELETE FROM alert_baselines WHERE rule_id IN (SELECT id FROM alert_rules WHERE stock_id = ?) AND NOT EXISTS (SELECT 1 FROM watch_group_items WHERE stock_id = ?)").run(stockId, stockId);
          db.prepare("UPDATE alert_rules SET enabled = 0, version = version + 1 WHERE stock_id = ? AND enabled = 1 AND NOT EXISTS (SELECT 1 FROM watch_group_items WHERE stock_id = ?)").run(stockId, stockId);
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
    listRules(): AlertRule[] {
      return db.prepare("SELECT * FROM alert_rules ORDER BY rowid").all().map((row: Record<string, unknown>) => ({ id: String(row.id), version: Number(row.version), stockId: String(row.stock_id), kind: row.kind as AlertRule["kind"], direction: row.direction as AlertRule["direction"], threshold: Number(row.threshold), enabled: row.enabled === 1 }));
    },
    createRule(input) {
      const rule = { ...input, id: randomUUID(), version: 1 };
      db.prepare("INSERT INTO alert_rules VALUES (?, ?, ?, ?, ?, ?, ?)").run(rule.id, rule.version, rule.stockId, rule.kind, rule.direction, rule.threshold, Number(rule.enabled));
      return rule;
    },
    updateRule(rule) {
      db.prepare("UPDATE alert_rules SET version = ?, kind = ?, direction = ?, threshold = ?, enabled = ? WHERE id = ?").run(rule.version, rule.kind, rule.direction, rule.threshold, Number(rule.enabled), rule.id);
    },
    deleteRule(id) { return db.prepare("DELETE FROM alert_rules WHERE id = ?").run(id).changes > 0; },
    listAlertEvents(limit): AlertEvent[] {
      return db.prepare("SELECT * FROM alert_events ORDER BY created_at_ms DESC, id DESC LIMIT ?").all(limit).map((row: Record<string, unknown>) => ({ id: Number(row.id), ruleId: String(row.rule_id), ruleVersion: Number(row.rule_version), stockId: String(row.stock_id), kind: row.kind as AlertRule["kind"], quoteAtMs: Number(row.quote_at_ms), observedValue: Number(row.observed_value), threshold: Number(row.threshold), direction: row.direction as AlertRule["direction"], sourceId: String(row.source_id), feedMode: row.feed_mode as FeedMode, createdAtMs: Number(row.created_at_ms) }));
    },
    listAlertBaselines() {
      return db.prepare("SELECT * FROM alert_baselines").all().map((row: Record<string, unknown>) => ({ ruleId: String(row.rule_id), version: Number(row.version), value: Number(row.value), asOfMs: Number(row.as_of_ms), sourceId: String(row.source_id), sessionStartMs: Number(row.session_start_ms) }));
    },
    clearAlertBaselines() { db.prepare("DELETE FROM alert_baselines").run(); },
    saveAlertEvaluation(events, baselines, nowMs) {
      db.exec("SAVEPOINT alert_evaluation");
      try {
        const insert = db.prepare("INSERT OR IGNORE INTO alert_events (rule_id, rule_version, stock_id, kind, quote_at_ms, observed_value, threshold, direction, source_id, created_at_ms, feed_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (const event of events) insert.run(event.ruleId, event.ruleVersion, event.stockId, event.kind, event.quoteAtMs, event.observedValue, event.threshold, event.direction, event.sourceId, event.createdAtMs, event.feedMode);
        db.prepare("DELETE FROM alert_baselines").run();
        const baselineInsert = db.prepare("INSERT INTO alert_baselines VALUES (?, ?, ?, ?, ?, ?)");
        for (const baseline of baselines) baselineInsert.run(baseline.ruleId, baseline.version, baseline.value, baseline.asOfMs, baseline.sourceId, baseline.sessionStartMs);
        if (events.length) this.pruneAlertEvents(nowMs);
        db.exec("RELEASE alert_evaluation");
      } catch (error) { db.exec("ROLLBACK TO alert_evaluation; RELEASE alert_evaluation"); throw error; }
    },
    pruneAlertEvents(nowMs) {
      const expired = db.prepare("DELETE FROM alert_events WHERE created_at_ms < ?").run(nowMs - 90 * DAY_MS).changes;
      const excess = db.prepare("DELETE FROM alert_events WHERE id IN (SELECT id FROM alert_events ORDER BY created_at_ms DESC, id DESC LIMIT -1 OFFSET 10000)").run().changes;
      return Number(expired) + Number(excess);
    },
    transaction(work) {
      db.exec("BEGIN");
      try { const result = work(); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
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
    readBars(query, sourceId) {
      const bars = db.prepare("SELECT * FROM bars WHERE stock_id = ? AND source_id = ? AND adjustment = 'none' AND trade_date BETWEEN ? AND ? ORDER BY trade_date").all(query.stockId, sourceId, query.from, query.to).map((row: Record<string, unknown>) => ({
        stockId: String(row.stock_id), period: "1d" as const, tradeDate: String(row.trade_date), open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close),
        volumeShares: row.volume_shares === null ? null : Number(row.volume_shares), adjustment: "none" as const, sourceId: String(row.source_id), fetchedAtMs: Number(row.fetched_at_ms),
      }));
      const coverage = db.prepare("SELECT from_date, to_date FROM bar_coverage WHERE stock_id = ? AND source_id = ? AND adjustment = 'none' AND to_date >= ? AND from_date <= ? ORDER BY from_date").all(query.stockId, sourceId, query.from, query.to).map((row: Record<string, unknown>) => ({ from: String(row.from_date), to: String(row.to_date) }));
      return { bars, coverage };
    },
    writeBars(bars, coverage) {
      db.exec("BEGIN");
      try {
        const insert = db.prepare("INSERT OR REPLACE INTO bars (stock_id, trade_date, adjustment, open, high, low, close, volume_shares, source_id, fetched_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (const bar of bars) insert.run(bar.stockId, bar.tradeDate, bar.adjustment, bar.open, bar.high, bar.low, bar.close, bar.volumeShares, bar.sourceId, bar.fetchedAtMs);
        if (coverage) db.prepare("INSERT OR IGNORE INTO bar_coverage (stock_id, source_id, adjustment, from_date, to_date) VALUES (?, ?, 'none', ?, ?)").run(coverage.stockId, coverage.sourceId, coverage.from, coverage.to);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    pruneBars(nowMs) {
      const today = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
      const cutoff = addDays(today, -(BAR_RETENTION_DAYS - 1));
      let removed = 0;
      db.exec("BEGIN");
      try {
        removed += Number(db.prepare("DELETE FROM bars WHERE trade_date < ?").run(cutoff).changes);
        const expiredCoverage = db.prepare("SELECT stock_id, source_id, adjustment, from_date, to_date FROM bar_coverage WHERE from_date < ?").all(cutoff) as Record<string, unknown>[];
        db.prepare("DELETE FROM bar_coverage WHERE from_date < ?").run(cutoff);
        const insertCoverage = db.prepare("INSERT OR IGNORE INTO bar_coverage (stock_id, source_id, adjustment, from_date, to_date) VALUES (?, ?, ?, ?, ?)");
        for (const row of expiredCoverage) {
          if (String(row.to_date) >= cutoff) insertCoverage.run(String(row.stock_id), String(row.source_id), String(row.adjustment), cutoff, String(row.to_date));
        }

        const remaining = Number(db.prepare("SELECT COUNT(*) AS count FROM bars").get()?.count ?? 0);
        if (remaining > MAX_BARS) {
          const excess = db.prepare("SELECT stock_id, source_id, adjustment, trade_date FROM bars ORDER BY trade_date, stock_id, source_id, adjustment LIMIT ?").all(remaining - MAX_BARS) as Record<string, unknown>[];
          const deleteBar = db.prepare("DELETE FROM bars WHERE stock_id = ? AND trade_date = ? AND adjustment = ? AND source_id = ?");
          const findCoverage = db.prepare("SELECT from_date, to_date FROM bar_coverage WHERE stock_id = ? AND source_id = ? AND adjustment = ? AND from_date <= ? AND to_date >= ?");
          const deleteCoverage = db.prepare("DELETE FROM bar_coverage WHERE stock_id = ? AND source_id = ? AND adjustment = ? AND from_date = ? AND to_date = ?");
          for (const row of excess) {
            const stockId = String(row.stock_id), sourceId = String(row.source_id), adjustment = String(row.adjustment), date = String(row.trade_date);
            removed += Number(deleteBar.run(stockId, date, adjustment, sourceId).changes);
            const ranges = findCoverage.all(stockId, sourceId, adjustment, date, date) as Record<string, unknown>[];
            for (const range of ranges) {
              const from = String(range.from_date), to = String(range.to_date);
              deleteCoverage.run(stockId, sourceId, adjustment, from, to);
              if (from < date) insertCoverage.run(stockId, sourceId, adjustment, from, addDays(date, -1));
              if (to > date) insertCoverage.run(stockId, sourceId, adjustment, addDays(date, 1), to);
            }
          }
        }
        db.exec("COMMIT");
        return removed;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    close() { db.close(); },
  };
}

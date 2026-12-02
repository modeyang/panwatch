import type { AlertEvent, AlertRule, Quote, Result } from "./domain.ts";
import type { AlertStore, MarketCalendar } from "./ports.ts";
import { quoteStatus } from "./quotes.ts";

type RuleInput = Pick<AlertRule, "stockId" | "kind" | "direction" | "threshold" | "enabled">;
type RuleError = "invalid-rule" | "invalid-threshold" | "rule-limit" | "stock-not-watched" | "not-found";
export function createAlertEngine(store: AlertStore, calendar: MarketCalendar, now: () => number = Date.now) {
  function valid(rule: RuleInput): RuleError | undefined {
    if (!/^(SSE|SZSE):\d{6}$/.test(rule.stockId) || !["price", "changeBps"].includes(rule.kind) || !["up", "down"].includes(rule.direction) || typeof rule.enabled !== "boolean") return "invalid-rule";
    if (!Number.isSafeInteger(rule.threshold) || (rule.kind === "price" && rule.threshold <= 0)) return "invalid-threshold";
    if (rule.enabled && !store.listStocks().some((stock) => stock.id === rule.stockId)) return "stock-not-watched";
  }
  return {
    listRules: () => store.listRules(),
    listEvents: (limit = 100) => store.listAlertEvents(Math.min(100, Math.max(1, limit))),
    createRule(input: RuleInput): Result<AlertRule, RuleError> {
      const error = valid(input);
      if (error) return { ok: false, error };
      if (store.listRules().filter((rule) => rule.stockId === input.stockId).length >= 4) return { ok: false, error: "rule-limit" };
      return { ok: true, value: store.createRule(input) };
    },
    updateRule(id: string, patch: Partial<Pick<RuleInput, "kind" | "direction" | "threshold" | "enabled">>): Result<AlertRule, RuleError> {
      const rule = store.listRules().find((item) => item.id === id);
      if (!rule) return { ok: false, error: "not-found" };
      const updated = { ...rule, ...patch, version: rule.version + 1 };
      const error = valid(updated);
      if (error) return { ok: false, error };
      store.updateRule(updated);
      return { ok: true, value: updated };
    },
    deleteRule(id: string): boolean {
      const deleted = store.deleteRule(id);
      return deleted;
    },
    clearBaselines() { store.clearAlertBaselines(); },
    evaluate(quotes: readonly Quote[], failedStockIds: readonly string[] = []): void {
      const at = now();
      const session = calendar.sessionAt(at);
      const rules = store.listRules().filter((rule) => rule.enabled);
      const next = new Map(store.listAlertBaselines().map((baseline) => [baseline.ruleId, baseline]));
      const events: Omit<AlertEvent, "id">[] = [];
      const current = new Map(quotes.map((quote) => [quote.stockId, quote]));
      for (const rule of rules) {
        const key = rule.id;
        const quote = current.get(rule.stockId);
        const value = rule.kind === "price" ? quote?.last : quote?.changeBps;
        if (failedStockIds.includes(rule.stockId) || !quote) continue;
        if (quote.asOfMs === null || (session.sessionStartMs !== undefined && quote.asOfMs < session.sessionStartMs)) { next.delete(key); continue; }
        if (value == null || session.phase !== "open" || session.sessionStartMs === undefined || quote.asOfMs > at || (quote.feedMode === "current" && quoteStatus(quote, at, calendar) !== "fresh")) continue;
        const saved = next.get(key);
        if (saved && saved.sourceId !== quote.sourceId) { next.delete(key); continue; }
        const prev = saved?.version === rule.version ? saved : undefined;
        if (prev && prev.sourceId === quote.sourceId && prev.sessionStartMs === session.sessionStartMs && quote.asOfMs <= prev.asOfMs) continue;
        if (prev && prev.sourceId === quote.sourceId && prev.sessionStartMs === session.sessionStartMs && (rule.direction === "up" ? prev.value < rule.threshold && value >= rule.threshold : prev.value > rule.threshold && value <= rule.threshold)) {
          events.push({ ruleId: rule.id, ruleVersion: rule.version, stockId: rule.stockId, kind: rule.kind, quoteAtMs: quote.asOfMs, observedValue: value, threshold: rule.threshold, direction: rule.direction, sourceId: quote.sourceId, feedMode: quote.feedMode, createdAtMs: at });
        }
        next.set(key, { ruleId: key, value, asOfMs: quote.asOfMs, sourceId: quote.sourceId, sessionStartMs: session.sessionStartMs, version: rule.version });
      }
      for (const id of next.keys()) if (!rules.some((rule) => rule.id === id)) next.delete(id);
      store.saveAlertEvaluation(events, [...next.values()], at);
    },
  };
}

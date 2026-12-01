import type { Bar, DateRange } from "./domain.ts";
import type { BarQuery, BarSource, BarStore, MarketCalendar } from "./ports.ts";

export interface BarView {
  sourceId: string;
  bars: Bar[];
  coverage: DateRange[];
  missing: DateRange | null;
  unavailable: boolean;
}

const DAY_MS = 86_400_000;
function addDays(date: string, count: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

function missingRange(from: string, to: string, coverage: readonly DateRange[]): DateRange | null {
  let cursor = from;
  for (const range of [...coverage].sort((a, b) => a.from.localeCompare(b.from))) {
    if (range.to < cursor || range.from > to) continue;
    if (range.from > cursor) return { from: cursor, to: addDays(range.from, -1) };
    cursor = addDays(range.to, 1);
    if (cursor > to) return null;
  }
  return cursor <= to ? { from: cursor, to } : null;
}

function mergeCoverage(ranges: readonly DateRange[], next: DateRange): DateRange[] {
  const all = [...ranges, next].sort((a, b) => a.from.localeCompare(b.from));
  const merged: DateRange[] = [];
  for (const range of all) {
    const previous = merged.at(-1);
    if (previous && range.from <= addDays(previous.to, 1)) previous.to = range.to > previous.to ? range.to : previous.to;
    else merged.push({ ...range });
  }
  return merged;
}

export function createHistoryEngine(options: { store: BarStore; source: BarSource; calendar: MarketCalendar; now?: () => number }) {
  const { store, source, calendar, now = Date.now } = options;
  store.pruneBars(now());
  return {
    async getDailyBars(stockId: string, options: { days?: number } = {}): Promise<BarView> {
      const days = options.days ?? 120;
      if (!Number.isInteger(days) || days < 1 || days > 120) throw new RangeError("days must be between 1 and 120");
      const at = now();
      const session = calendar.sessionAt(at);
      let to = at >= Date.parse(`${session.date}T15:00:00+08:00`) ? session.date : addDays(session.date, -1);
      while (to >= "0000-01-01" && calendar.isOpen(to) === false) to = addDays(to, -1);
      if (calendar.isOpen(to) !== true) {
        const from = addDays(session.date, -(days - 1));
        const cached = store.readBars({ stockId, from, to: session.date }, source.sourceId);
        return { sourceId: source.sourceId, bars: cached.bars.filter((bar) => bar.tradeDate < session.date), coverage: cached.coverage, missing: missingRange(from, session.date, cached.coverage), unavailable: cached.bars.length === 0 };
      }
      const from = addDays(to, -(days - 1));
      const barQuery: BarQuery = { stockId, from, to };
      const cached = store.readBars(barQuery, source.sourceId);
      let coverage = cached.coverage;
      let missing = missingRange(from, to, coverage);
      let requestFailed = false;
      while (missing) {
        const range = missing;
        let onlyClosed = true;
        for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
          if (calendar.isOpen(date) !== false) { onlyClosed = false; break; }
        }
        if (onlyClosed) {
          store.writeBars([], { stockId, sourceId: source.sourceId, ...range });
          coverage = mergeCoverage(coverage, range);
          missing = missingRange(from, to, coverage);
          continue;
        }
        const requestedSource = source.sourceId;
        let result;
        try { result = await source.fetchDailyBars({ ...barQuery, ...range }, AbortSignal.timeout(8_000)); }
        catch { result = { ok: false as const, error: { kind: "unavailable" as const } }; }
        if (requestedSource !== source.sourceId) {
          coverage = store.readBars(barQuery, source.sourceId).coverage;
          missing = missingRange(from, to, coverage);
          continue;
        }
        if (!result.ok) { requestFailed = true; break; }
        const validBars = result.value.bars.filter((bar) => bar.stockId === stockId && bar.sourceId === source.sourceId && bar.adjustment === "none" && bar.tradeDate >= range.from && bar.tradeDate <= range.to && bar.low <= Math.min(bar.open, bar.close) && bar.high >= Math.max(bar.open, bar.close));
        const dates = new Set(validBars.map((bar) => bar.tradeDate));
        let complete = result.value.issues === undefined && result.value.coveredFrom === range.from && result.value.coveredThrough === range.to && validBars.length === result.value.bars.length;
        for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
          const open = calendar.isOpen(date);
          if (open === undefined || (open && !dates.has(date))) complete = false;
        }
        // 停牌/上市前的空区间无法与漏数区分，宁可保留缺口，不把区间冒记为已覆盖。
        if (!complete) {
          if (validBars.length) { store.writeBars(validBars); store.pruneBars(now()); }
          requestFailed = true;
          break;
        }
        store.writeBars(validBars, { stockId, sourceId: source.sourceId, from: range.from, to: range.to });
        store.pruneBars(now());
        coverage = mergeCoverage(coverage, range);
        missing = missingRange(from, to, coverage);
      }
      const fresh = store.readBars(barQuery, source.sourceId);
      const closedBars = fresh.bars.filter((bar) => bar.tradeDate >= from && bar.tradeDate <= to && (session.phase !== "open" || bar.tradeDate < session.date));
      const remaining = missingRange(from, to, fresh.coverage);
      return { sourceId: source.sourceId, bars: closedBars, coverage: fresh.coverage, missing: remaining, unavailable: closedBars.length === 0 && (requestFailed || remaining !== null) };
    },
  };
}

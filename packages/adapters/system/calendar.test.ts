import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createMarketCalendar } from "./calendar.ts";
import { quoteStatus } from "../../engine/src/quotes.ts";

const data = JSON.parse(readFileSync(new URL("../../../apps/local-server/data/calendar/cn-2026.json", import.meta.url), "utf8"));
const calendar = createMarketCalendar(data);
const at = (date: string, time = "10:00") => Date.parse(`${date}T${time}:00+08:00`);

test("静态交易日历与覆盖边界", () => {
  assert.equal(data.open_days.length, 242);
  assert.equal(calendar.isOpen("2026-12-31"), true);
  assert.equal(calendar.isOpen("2026-12-05"), false);
  assert.equal(calendar.isOpen("2026-01-01"), undefined); // 数据覆盖从 2026-01-05 开始，范围外不猜测
  assert.equal(calendar.isOpen("2026-10-01"), false);
  assert.equal(calendar.isOpen("2027-01-04"), undefined);
  assert.equal(calendar.isOpen("2025-12-31"), undefined);
  assert.equal(calendar.nextOpen("2026-10-01"), "2026-10-08");
  assert.equal(calendar.sessionOf(at("2026-12-01", "09:00")), "pre-open");
  assert.equal(calendar.sessionOf(at("2026-12-01", "12:00")), "lunch");
  assert.equal(calendar.sessionOf(at("2026-12-05")), "non-trading-day");
  assert.equal(calendar.sessionAt(at("2027-01-04")).phase, "unknown");
  assert.equal(quoteStatus({ stockId: "SSE:600000", last: 100, changeBps: 0, asOfMs: at("2026-12-01", "11:20"), receivedAtMs: at("2026-12-01", "11:20"), sourceId: "test", feedMode: "current" }, at("2026-12-01", "13:01"), calendar), "stale");
});

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openGroupStore } from "../packages/adapters/sqlite/store.ts";
import type { Bar } from "../packages/engine/src/domain.ts";

const dir = mkdtempSync(join(tmpdir(), "panwatch-capacity-"));
const path = join(dir, "capacity.sqlite");
const store = openGroupStore(path);
try {
  const bars: Bar[] = [];
  const today = Date.parse("2026-12-01T00:00:00Z");
  for (let stock = 0; stock < 300; stock++) {
    const stockId = `SSE:${String(stock).padStart(6, "0")}`;
    for (let day = 0; day < 100; day++) {
      const tradeDate = new Date(today - day * 86_400_000).toISOString().slice(0, 10);
      bars.push({ stockId, period: "1d", tradeDate, open: 100_000, high: 120_000, low: 90_000, close: 110_000, volumeShares: 100_000, adjustment: "none", sourceId: "tencent", fetchedAtMs: today });
    }
    store.writeBars([], { stockId, sourceId: "tencent", from: bars[bars.length - 1].tradeDate, to: bars[bars.length - 100].tradeDate });
  }
  store.writeBars(bars);
  const sqlite = statSync(path).size;
  const wal = statSync(`${path}-wal`).size;
  console.log(JSON.stringify({ bars: bars.length, coverage: 300, sqlite, wal, total: sqlite + wal, within32MiB: sqlite + wal <= 32 * 1024 * 1024 }));
} finally { store.close(); rmSync(dir, { recursive: true, force: true }); }

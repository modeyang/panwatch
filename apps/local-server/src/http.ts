import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { createGroupEngine } from "../../../packages/engine/src/index.ts";
import type { createQuoteEngine } from "../../../packages/engine/src/quotes.ts";
import type { createScheduler } from "../../../packages/engine/src/scheduler.ts";
import type { createHistoryEngine } from "../../../packages/engine/src/history.ts";
import type { createAlertEngine } from "../../../packages/engine/src/alerts.ts";

type GroupEngine = ReturnType<typeof createGroupEngine>;
type QuoteEngine = ReturnType<typeof createQuoteEngine>;
const page = readFileSync(fileURLToPath(new URL("../../web/index.html", import.meta.url)));

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

export function createHttpServer(engine: GroupEngine, quotes?: QuoteEngine, scheduler?: ReturnType<typeof createScheduler>, history?: ReturnType<typeof createHistoryEngine>, alerts?: ReturnType<typeof createAlertEngine>) {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const address = req.socket.localAddress;
    const port = req.socket.localPort;
    if (address !== "127.0.0.1" || req.headers.host !== `127.0.0.1:${port}`) {
      return json(res, 403, { error: "invalid-host" });
    }
    if ((req.method === "POST" || req.method === "PATCH" || req.method === "DELETE") && req.headers.origin !== `http://127.0.0.1:${port}`) {
      return json(res, 403, { error: "invalid-origin" });
    }
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(page);
    }
    if (req.method === "GET" && req.url === "/api/health") return json(res, 200, { ok: true });
    if (req.method === "GET" && req.url === "/api/state") {
      const stocks = quotes ? quotes.state() : engine.listStocks().map((stock) => ({ ...stock, quote: null, lastError: null }));
      return json(res, 200, { groups: engine.listGroups(), stocks, ...(scheduler ? { scheduler: scheduler.status() } : {}), ...(alerts ? { alertRules: alerts.listRules(), alertEvents: alerts.listEvents(), alertDegraded: quotes?.alertDegraded() ?? false } : {}) });
    }
    if (req.method === "GET" && /^\/api\/alerts\/events(?:\?.*)?$/.test(req.url ?? "")) {
      if (!alerts) return json(res, 503, { error: "alerts-unavailable" });
      const limit = Number(new URL(req.url!, "http://127.0.0.1").searchParams.get("limit") ?? "100");
      if (!Number.isInteger(limit) || limit < 1) return json(res, 400, { error: "invalid-limit" });
      try { return json(res, 200, alerts.listEvents(limit)); } catch { return json(res, 503, { error: "storage-unavailable" }); }
    }
    const alertPath = /^\/api\/alerts\/rules\/([^/?#]+)$/.exec(req.url ?? "");
    if (req.method === "DELETE" && alertPath) {
      if (!alerts) return json(res, 503, { error: "alerts-unavailable" });
      try { return alerts.deleteRule(decodeURIComponent(alertPath[1])) ? res.writeHead(204).end() : json(res, 404, { error: "not-found" }); }
      catch { return json(res, 503, { error: "storage-unavailable" }); }
    }
    const barPath = req.method === "GET" && /^\/api\/stocks\/([^/?#]+)\/bars(?:\?([^#]*))?$/.exec(req.url ?? "");
    if (barPath) {
      let stockId: string;
      try { stockId = decodeURIComponent(barPath[1]); } catch { return json(res, 400, { error: "invalid-stock" }); }
      if (!/^(SSE|SZSE):\d{6}$/.test(stockId)) return json(res, 400, { error: "invalid-stock" });
      const params = new URLSearchParams(barPath[2] ?? "");
      const days = Number(params.get("days") ?? "120");
      if (!Number.isInteger(days) || days < 1 || days > 120) return json(res, 400, { error: "invalid-days" });
      if (!history) return json(res, 503, { error: "history-unavailable" });
      try { return json(res, 200, await history.getDailyBars(stockId, { days })); }
      catch { return json(res, 503, { error: "storage-unavailable" }); }
    }
    if (req.method === "POST" && req.url === "/api/quotes/refresh") {
      if (!quotes) return json(res, 503, { error: "quotes-unavailable" });
      try {
        return json(res, 200, await (scheduler ? scheduler.refresh() : quotes.refresh()));
      } catch {
        return json(res, 503, { error: "refresh-failed" });
      }
    }
    const stockPath = /^(POST)\/api\/groups\/([^/?#]+)\/stocks$/.exec(`${req.method ?? ""}${req.url ?? ""}`);
    const removeStockPath = req.method === "DELETE" && /^\/api\/groups\/([^/?#]+)\/stocks\/([^/?#]+)$/.exec(req.url ?? "");
    if (removeStockPath) {
      let groupId: string;
      let stockId: string;
      try {
        groupId = decodeURIComponent(removeStockPath[1]);
        stockId = decodeURIComponent(removeStockPath[2]);
      } catch {
        return json(res, 400, { error: "invalid-command" });
      }
      try {
        const result = engine.removeStock(groupId, stockId);
        if (result.ok) return res.writeHead(204).end();
        return json(res, 404, { error: result.error });
      } catch {
        return json(res, 503, { error: "storage-unavailable" });
      }
    }
    const groupPath = (req.method === "DELETE" || req.method === "PATCH") && /^\/api\/groups\/([^/?#]+)$/.exec(req.url ?? "");
    if (groupPath && req.method === "DELETE") {
      let id: string;
      try {
        id = decodeURIComponent(groupPath[1]);
      } catch {
        return json(res, 400, { error: "invalid-command" });
      }
      try {
        const result = engine.deleteGroup(id);
        if (result.ok) return res.writeHead(204).end();
        return json(res, result.error === "not-found" ? 404 : 409, { error: result.error === "not-found" ? "not-group" : result.error });
      } catch {
        return json(res, 503, { error: "storage-unavailable" });
      }
    }
    const createAlert = req.method === "POST" && req.url === "/api/alerts/rules";
    const editAlert = req.method === "PATCH" && alertPath;
    const createGroup = req.method === "POST" && req.url === "/api/groups";
    const renameGroup = req.method === "PATCH" ? groupPath : null;
    const addStock = req.method === "POST" ? stockPath : null;
    if (!createAlert && !editAlert && !createGroup && !renameGroup && !addStock && (req.method !== "POST" || req.url !== "/api/commands")) return json(res, 404, { error: "not-found" });

    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req as IncomingMessage) {
        const data = Buffer.from(chunk);
        bytes += data.length;
        if (bytes > 4096) return json(res, 413, { error: "request-too-large" });
        chunks.push(data);
      }
      const command: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (createAlert || editAlert) {
        if (!alerts) return json(res, 503, { error: "alerts-unavailable" });
        if (!command || typeof command !== "object" || Array.isArray(command)) return json(res, 400, { error: "invalid-rule" });
        const obj = command as Record<string, unknown>;
        const keys = createAlert ? ["stockId", "kind", "direction", "threshold", "enabled"] : ["kind", "direction", "threshold", "enabled"];
        if (Object.keys(obj).some((key) => !keys.includes(key)) || (!createAlert && !Object.keys(obj).length)) return json(res, 400, { error: "invalid-rule" });
        if (createAlert && obj.enabled === undefined) obj.enabled = true;
        if (createAlert && (typeof obj.stockId !== "string" || typeof obj.kind !== "string" || typeof obj.direction !== "string" || typeof obj.threshold !== "number" || typeof obj.enabled !== "boolean")) return json(res, 400, { error: "invalid-rule" });
        const result = createAlert
          ? alerts.createRule({ stockId: String(obj.stockId), kind: obj.kind as "price" | "changeBps", direction: obj.direction as "up" | "down", threshold: Number(obj.threshold), enabled: Boolean(obj.enabled) })
          : alerts.updateRule(decodeURIComponent(alertPath![1]), obj as Parameters<typeof alerts.updateRule>[1]);
        if (result.ok) return json(res, createAlert ? 201 : 200, result.value);
        return json(res, result.error === "not-found" ? 404 : ["rule-limit", "stock-not-watched"].includes(result.error) ? 409 : 400, { error: result.error });
      }
      if (addStock) {
        if (!command || typeof command !== "object" || !("exchange" in command) || !("code" in command) || typeof command.exchange !== "string" || typeof command.code !== "string") {
          return json(res, 400, { error: "invalid-code" });
        }
        let groupId: string;
        try { groupId = decodeURIComponent(addStock[2]); } catch { return json(res, 400, { error: "invalid-command" }); }
        const result = engine.addStock(groupId, command.exchange as "SSE" | "SZSE", command.code);
        if (result.ok) return json(res, 201, result.value);
        const status = result.error === "not-group" ? 404 : result.error === "invalid-code" ? 400 : 409;
        return json(res, status, { error: result.error });
      }
      if (createGroup || renameGroup) {
        if (!command || typeof command !== "object" || !("name" in command) || typeof command.name !== "string") {
          return json(res, 400, { error: "invalid-name" });
        }
        if (createGroup) {
          const result = engine.createGroup(command.name);
          return result.ok ? json(res, 201, result.value) : json(res, result.error === "group-limit" ? 409 : 400, { error: result.error });
        }
        let id: string;
        try { id = decodeURIComponent((renameGroup as RegExpExecArray)[1]); } catch { return json(res, 400, { error: "invalid-command" }); }
        const result = engine.renameGroup(id, command.name);
        return result.ok ? json(res, 200, result.value) : json(res, result.error === "not-found" ? 404 : 400, { error: result.error === "not-found" ? "not-group" : result.error });
      }
      if (!command || typeof command !== "object" || !("op" in command)) return json(res, 400, { error: "invalid-command" });
      if (command.op === "saveGroup" && "name" in command && typeof command.name === "string") {
        const result = engine.createGroup(command.name);
        return result.ok ? json(res, 201, result.value) : json(res, 400, { error: result.error });
      }
      if (command.op === "deleteGroup" && "id" in command && typeof command.id === "string") {
        const result = engine.deleteGroup(command.id);
        return result.ok ? json(res, 200, { ok: true }) : json(res, result.error === "not-found" ? 404 : 409, { error: result.error });
      }
      return json(res, 400, { error: "invalid-command" });
    } catch (error) {
      if (error instanceof SyntaxError) return json(res, 400, { error: "invalid-json" });
      return json(res, 503, { error: "storage-unavailable" });
    }
  });
}

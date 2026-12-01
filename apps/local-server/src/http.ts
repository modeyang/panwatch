import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { createGroupEngine } from "../../../packages/engine/src/index.ts";

type GroupEngine = ReturnType<typeof createGroupEngine>;
const page = readFileSync(fileURLToPath(new URL("../../web/index.html", import.meta.url)));

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

export function createHttpServer(engine: GroupEngine) {
  return createServer(async (req, res) => {
    const address = req.socket.localAddress;
    const port = req.socket.localPort;
    if (address !== "127.0.0.1" || req.headers.host !== `127.0.0.1:${port}`) {
      return json(res, 403, { error: "invalid-host" });
    }
    if ((req.method === "POST" || req.method === "DELETE") && req.headers.origin !== `http://127.0.0.1:${port}`) {
      return json(res, 403, { error: "invalid-origin" });
    }
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(page);
    }
    if (req.method === "GET" && req.url === "/api/health") return json(res, 200, { ok: true });
    if (req.method === "GET" && req.url === "/api/state") return json(res, 200, { groups: engine.listGroups() });
    const groupPath = req.method === "DELETE" && /^\/api\/groups\/([^/?#]+)$/.exec(req.url ?? "");
    if (groupPath) {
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
    if (req.method !== "POST" || req.url !== "/api/commands") return json(res, 404, { error: "not-found" });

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

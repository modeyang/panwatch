import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { openGroupStore } from "../../../packages/adapters/sqlite/store.ts";
import { createGroupEngine } from "../../../packages/engine/src/index.ts";
import { createHttpServer } from "./http.ts";

async function call(port: number, path: string, options: { method?: string; host?: string; origin?: string; body?: unknown } = {}) {
  const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: {
      Host: options.host ?? `127.0.0.1:${port}`,
      ...(options.origin ? { Origin: options.origin } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end(options.body ? JSON.stringify(options.body) : undefined);
  });
  return result;
}

test("DELETE group enforces origin and reports default, missing, and successful deletion", async () => {
  const store = openGroupStore(":memory:");
  const engine = createGroupEngine(store);
  const created = engine.createGroup("临时分组");
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("创建测试分组失败");
  const server = createHttpServer(engine);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    const options = { method: "DELETE", origin };
    const crossSite = await call(port, `/api/groups/${created.value.id}`, { method: "DELETE", origin: "https://evil.example" });
    assert.deepEqual([crossSite.status, JSON.parse(crossSite.body)], [403, { error: "invalid-origin" }]);
    const defaultGroup = await call(port, "/api/groups/default", options);
    assert.deepEqual([defaultGroup.status, JSON.parse(defaultGroup.body)], [409, { error: "default-group" }]);
    const missing = await call(port, "/api/groups/missing", options);
    assert.deepEqual([missing.status, JSON.parse(missing.body)], [404, { error: "not-group" }]);
    const deleted = await call(port, `/api/groups/${created.value.id}`, options);
    assert.deepEqual(deleted, { status: 204, body: "" });
    assert.deepEqual(engine.listGroups().map((group) => group.id), ["default"]);
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
});

test("HTTP and SQLite persist groups, protect default group and reject cross-site requests", async () => {
  const dir = mkdtempSync(join(tmpdir(), "panwatch-test-"));
  const path = join(dir, "test.sqlite");
  let store = openGroupStore(path);
  let server = createHttpServer(createGroupEngine(store));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    assert.equal((await call(port, "/")).status, 200);
    assert.equal((await call(port, "/api/health")).status, 200);
    assert.deepEqual(JSON.parse((await call(port, "/api/state")).body).groups, [{ id: "default", name: "默认分组", orderedStockIds: [], isDefault: true }]);
    assert.equal((await call(port, "/api/commands", { method: "POST", origin, body: { op: "saveGroup", name: "研究组" } })).status, 201);
    const forbidden = await call(port, "/api/commands", { method: "POST", origin, body: { op: "deleteGroup", id: "default" } });
    assert.deepEqual([forbidden.status, JSON.parse(forbidden.body).error], [409, "default-group"]);
    const host = await call(port, "/api/state", { host: "evil.example" });
    assert.deepEqual([host.status, JSON.parse(host.body).error], [403, "invalid-host"]);
    const crossSite = await call(port, "/api/commands", { method: "POST", origin: "https://evil.example", body: { op: "saveGroup", name: "非法" } });
    assert.deepEqual([crossSite.status, JSON.parse(crossSite.body).error], [403, "invalid-origin"]);
    assert.equal((await call(port, "/api/commands", { method: "GET" })).status, 404);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    store = openGroupStore(path);
    server = createHttpServer(createGroupEngine(store));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    port = (server.address() as { port: number }).port;
    assert.deepEqual(JSON.parse((await call(port, "/api/state")).body).groups.map((group: { name: string }) => group.name), ["默认分组", "研究组"]);
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

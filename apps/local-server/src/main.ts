import { createGroupEngine } from "../../../packages/engine/src/index.ts";
import { openGroupStore } from "../../../packages/adapters/sqlite/store.ts";
import { createHttpServer } from "./http.ts";

const port = Number(process.env.PORT ?? "3000");
const path = process.env.PANWATCH_DB ?? "panwatch.sqlite";
try {
  const store = openGroupStore(path);
  let engine: ReturnType<typeof createGroupEngine>;
  try {
    engine = createGroupEngine(store);
  } catch (error) {
    store.close();
    throw error;
  }
  const server = createHttpServer(engine);
  server.on("error", (error) => {
    console.error(`服务启动失败：${error.message}`);
    store.close();
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`panwatch 已启动：http://127.0.0.1:${port}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => server.close(() => store.close()));
  }
} catch (error) {
  console.error(`存储启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

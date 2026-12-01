# 更新记录

## 未发布

- 增加最小 CI 门禁：Node.js 24 执行 `npm ci`、类型检查和测试，推送及面向 main 的 PR 自动触发；同分支旧运行自动取消，超时 10 分钟。
- 文件：`.github/workflows/ci.yml`、`README.md`、`CHANGELOG.md`；本地与 GitHub Actions 验证结果见对应 PR。

- 完成 [#4](https://github.com/modeyang/panwatch/issues/4)：新增沪深标的、分组归属的有序 SQLite 持久化、50 只去重上限、增删 HTTP 路由与待验证标的 UI。
- 验证：`npm run typecheck` 通过；`npm test` 16 项通过；真实服务实测新增/跨组/重复/第 51 只/跨站/前导零/移除及进程重启持久化。
- 限制：不接行情、不补全名称、不判定无效标的；CI 结果待 PR 创建后确认。
- 文件：`apps/local-server/src/http.ts`、`apps/local-server/src/http.test.ts`、`apps/web/index.html`、`packages/adapters/sqlite/store.ts`、`packages/engine/src/domain.ts`、`packages/engine/src/index.ts`、`packages/engine/src/ports.ts`、`packages/engine/src/groups.test.ts`、`CHANGELOG.md`。

- 完成 [#3](https://github.com/modeyang/panwatch/issues/3)：分组新建、改名、删除页面与同源接口；默认组不可删除，最多 10 组。
- 验证：`npm test` 8 项通过、`npm run typecheck` 通过；浏览器实测页面操作与超限提示，真实进程实测接口、跨站拒绝和重启后 SQLite 持久化。
- 限制：标的及分组归属的持久化尚未实现；使用假存储验证删除分组不改变其他组的归属。
- 文件：`apps/local-server/src/http.ts`、`apps/local-server/src/http.test.ts`、`apps/web/index.html`、`packages/adapters/sqlite/store.ts`、`packages/engine/src/index.ts`、`packages/engine/src/ports.ts`、`packages/engine/src/groups.test.ts`、`CHANGELOG.md`。

- 完成 #2：单机回环服务、SQLite 默认分组与持久化、创建分组、Host/Origin 检查及默认组删除保护；页面通过同源接口展示分组。
- 验证：`npm test` 4 项通过、`npm run typecheck` 通过；实测启动、健康检查、创建与重启、默认组删除拒绝及错误 Host/跨站 POST 拒绝。
- 限制：本阶段不实现报价、日 K 和提醒；Node.js 24，SQLite 路径可通过 `PANWATCH_DB` 指定。
- 文件：`package.json`、`package-lock.json`、`tsconfig.json`、`apps/local-server/src/{main,http,http.test}.ts`、`apps/web/index.html`、`packages/adapters/sqlite/store.ts`、`packages/engine/src/{domain,ports,index,groups.test}.ts`。

- 初始化单机盯盘项目的 npm workspaces 骨架与需求、路线图、架构、模块地图、领域术语和 ADR；配置 GitHub Issues 与五个 triage 标签。
- 收录接口契约和脱敏样本，记录基金估值源失效与重新选源待验项，补充仓库入口和目录占位文件。
- 验证：Markdown 相对链接目标检查、GitHub 私有仓库和标签检查、Git 工作区状态检查；无业务实现，数据源时效与交易日历仍待验收。
- 文件：`README.md`、`package.json`、`.gitignore`、`AGENTS.md`、`GLOSSARY.md`、`docs/` 和 `apps/`、`packages/` 下的目录占位文件。

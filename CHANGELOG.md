# 更新记录

## 未发布

- 完成 #2：单机回环服务、SQLite 默认分组与持久化、创建分组、Host/Origin 检查及默认组删除保护；页面通过同源接口展示分组。
- 验证：`npm test` 4 项通过、`npm run typecheck` 通过；实测启动、健康检查、创建与重启、默认组删除拒绝及错误 Host/跨站 POST 拒绝。
- 限制：本阶段不实现报价、日 K 和提醒；Node.js 24，SQLite 路径可通过 `PANWATCH_DB` 指定。
- 文件：`package.json`、`package-lock.json`、`tsconfig.json`、`apps/local-server/src/{main,http,http.test}.ts`、`apps/web/index.html`、`packages/adapters/sqlite/store.ts`、`packages/engine/src/{domain,ports,index,groups.test}.ts`。

- 初始化单机盯盘项目的 npm workspaces 骨架与需求、路线图、架构、模块地图、领域术语和 ADR；配置 GitHub Issues 与五个 triage 标签。
- 收录接口契约和脱敏样本，记录基金估值源失效与重新选源待验项，补充仓库入口和目录占位文件。
- 验证：Markdown 相对链接目标检查、GitHub 私有仓库和标签检查、Git 工作区状态检查；无业务实现，数据源时效与交易日历仍待验收。
- 文件：`README.md`、`package.json`、`.gitignore`、`AGENTS.md`、`GLOSSARY.md`、`docs/` 和 `apps/`、`packages/` 下的目录占位文件。

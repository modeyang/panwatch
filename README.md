# panwatch

本地优先的沪深 A 股盯盘应用。启动后在 localhost 使用：按市场和代码录入自选股，看分组报价与日 K，设本地价格或涨跌幅提醒；进程关掉才停止盯盘，浏览器标签页关掉不影响提醒评估。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/product/requirements.md](docs/product/requirements.md) | P0/P1/P2 功能、验收标准、排除项 |
| [docs/roadmap.md](docs/roadmap.md) | 三阶段里程碑、风险与处置、待验项 |
| [docs/design/architecture.md](docs/design/architecture.md) | 领域模型、端口契约、刷新与存储、技术选型 |
| [docs/design/module-map.md](docs/design/module-map.md) | 文件归属与扩展改动面 |
| [GLOSSARY.md](GLOSSARY.md) | 领域术语与单位约定 |
| [docs/adr/](docs/adr/) | 架构决策记录 |
| [docs/agents/](docs/agents/) | issue tracker / triage 标签 / 领域文档约定（工程技能读取） |

## 仓库结构

`docs/product/` 存放需求，`docs/design/` 存放架构、模块地图与接口契约，`docs/adr/` 存放架构决策，`docs/agents/` 存放工程技能配置；`docs/roadmap.md` 记录里程碑与待验项。

npm workspaces。`apps/local-server` 是回环 HTTP 进程，`apps/web` 是浏览器界面，`packages/engine` 是可独立导入的盯盘引擎，`packages/adapters` 实现行情、存储、系统时钟等端口，`packages/research` 后补研究任务与回放。目录按 [模块地图](docs/design/module-map.md) 建好，业务代码尚未开始。

## 工程技能与生命周期

使用 GitHub Issues 管理需求和任务，按 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix` 五个标签分流；领域术语保存在根目录 `GLOSSARY.md`，架构决策保存在 `docs/adr/`。工程技能的具体约定见 [docs/agents/](docs/agents/)。

## 命令

```sh
npm test            # node --test
```

## CI

推送任意分支或向 main 发起 PR 时，GitHub Actions 使用 Node.js 24 执行依赖安装、类型检查和测试。
本地等价命令：`npm ci && npm run typecheck && npm test`。

## 状态

骨架阶段：只有文档与目录，没有实现代码。

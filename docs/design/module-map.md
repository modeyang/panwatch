# 模块地图与扩展改动面

下列文件名是实施约定。生产源文件按 P0 创建，标注为后补的目录随首个实际用例启用。见 [架构与端口](architecture.md) 与 [需求](../product/requirements.md)。

```text
.
├── package.json                       npm workspaces 与统一启动、构建、测试命令
├── GLOSSARY.md                        领域术语与单位约定
├── docs/
│   ├── product/requirements.md        优先级、验收与排除项
│   ├── roadmap.md                     里程碑、风险与待验项
│   ├── design/
│   │   ├── architecture.md            模型、端口、刷新与存储
│   │   └── module-map.md              文件归属与扩展改动
│   ├── adr/                           架构决策记录
│   └── agents/                        issue tracker、triage 标签、领域文档约定
├── apps/
│   ├── local-server/src/              回环 HTTP 进程
│   │   ├── main.ts                   装配并管理启动与关停
│   │   ├── http.ts                   静态资源、路由、DTO 校验及响应映射
│   │   └── http.test.ts              假引擎验证 HTTP 行为
│   └── web/                          浏览器界面
│       ├── index.html                页面入口
│       └── src/
│           ├── main.ts               页面状态、操作、报价和提醒渲染
│           ├── api.ts                同源 HTTP 和 DTO 类型
│           └── daily-chart.ts        日 K 及相应的文本呈现
└── packages/
    ├── engine/src/                    可独立导入的盯盘引擎
    │   ├── index.ts                  createMonitor 与公开接口
    │   ├── domain.ts                 领域类型、标识及数值校验
    │   ├── ports.ts                  行情、存储、时钟及日历端口
    │   ├── quotes.ts                 报价刷新、逐股状态与名称补全
    │   ├── quotes.test.ts            假端口验证成功覆盖、失败保留与状态判定
    │   ├── monitor.ts                调度、缓存、命令、订阅与提交顺序
    │   ├── monitor.test.ts           假端口验证刷新、降级和提交失败
    │   ├── alerts.ts                 越界评估与规则分发表
    │   ├── alerts.test.ts            规则纯计算与重复样本
    │   ├── history.ts                日 K 查询、覆盖及保留策略
    │   ├── history.test.ts           历史缺口及替换源测试
    │   └── extensions.ts             后补，AI、选股、策略和信号契约
    ├── adapters/                     生产端口的具体实现
    │   ├── eastmoney/                东财候选
    │   │   ├── index.ts              报价和日 K，消费供应商字段
    │   │   ├── index.test.ts         测试解码、失败与限速
    │   │   └── fixtures/             东财已核验及错误样本
    │   ├── sqlite/                   单文件存储
    │   │   ├── store.ts              读写和事务
    │   │   ├── schema.sql            初始结构，后续变更用编序迁移
    │   │   └── store.test.ts         临时库验证重启、原子性及清理
    │   ├── system/                   本机时钟与交易日表
    │   │   ├── clock.ts              系统定时与取消
    │   │   ├── calendar.ts           日历加载和交易时段
    │   │   └── trading-days.json     有来源及覆盖信息的交易日表
    │   └── tencent/                  备源（最小实现，端到端可切换）
    │       ├── index.ts              实现已核验的行情端口
    │       ├── index.test.ts         样本和端口行为测试
    │       └── fixtures/             腾讯行情样本
    └── research/src/                 后补，研究任务和回放驱动
        ├── run.ts                    选股与策略入口，按时间回放
        ├── strategies.ts             按 ID 与版本装配策略
        ├── moving-average.ts         新策略示例
        └── moving-average.test.ts    固定样本和未来数据隔离测试
```

当前仓库只有上表的目录骨架（空目录带 `.gitkeep`），文件名在开工时按需创建。

新增模型供应商时，模型依赖留在 `packages/adapters/` 下，由其实现 `engine/src/extensions.ts` 中的 `Enricher`。外部信号提供方同样通过适配器实现 `SignalSource`；盯盘进程在有信号展示需求时装配其读取用例。

## 加一个新数据源

以只替换现价源的腾讯候选为例。

1. 新增 `packages/adapters/tencent/index.ts`，实现 `QuoteSource`。适配市场、编码、行情时间和延时模式，处理批次、超时、限流与空值。
2. 新增 `packages/adapters/tencent/index.test.ts` 和 `packages/adapters/tencent/fixtures/`，覆盖缺时间、部分成功、无有效报价和 429。
3. 修改 `apps/local-server/src/main.ts` 的报价装配。历史源独立装配，供应商若也有已核验的日 K 可同时提供 `BarSource`。
4. 领域、提醒、历史用例、SQLite、HTTP、Web 与原有端口替身测试沿用。端口只随业务语义变化更新。

## 加一个新提醒类型

以只使用当前和前一个有效报价的「绝对涨跌幅上穿」为例，复用既有阈值和事件模型。

1. 在 `packages/engine/src/domain.ts` 增加 `kind` 并校验非负基点阈值。在 `packages/engine/src/alerts.ts` 注册对 `abs(changeBps)` 的越界计算，沿用连续样本与事件 ID 规则。
2. 在 `packages/engine/src/alerts.test.ts` 增加负值取绝对值、等于阈值和重复样本的测试。
3. 在 `apps/web/src/main.ts` 添加规则选项和单位，同步更新 `apps/web/src/api.ts` 的规则联合类型。HTTP 校验通用 DTO 结构，kind 由引擎校验。SQLite 以文本存规则类型，历史记录仍可读取。
4. 数据源、轮询、历史、持久化表及发布机制沿用。需要跨日累计或其它输入的规则，届时扩充该规则的输入及状态契约。

## 加一个新策略

以研究入口已落地后加入移动平均信号为例。

1. 新增 `packages/research/src/moving-average.ts`，实现 `Strategy.evaluate(frame, state)`。算法窗口、预热样本数与信号证据归该策略。
2. 新增 `packages/research/src/moving-average.test.ts`，验证预热、越界和固定时间边界下的回放，断言边界后的样本不影响已知信号。
3. 修改 `packages/research/src/strategies.ts`，注册 ID 与版本。既有 `packages/research/src/run.ts` 按 ID 和版本选择，首个研究任务才建设入口和注册表。
4. 数据源适配器、引擎刷新与提醒、HTTP、Web 和 SQLite 沿用。后续外部信号展示使用 `SignalSource`。

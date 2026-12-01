# panwatch 架构

## 证据与设计范围

爱盯盘 3.0.14 的静态分析确认了自选分组、报价、K 线、价格与涨跌幅提醒，以及东财批量与历史行情调用路径。运行时逐条核对了 409 条请求中 59 条由扩展发出的请求，分布为腾讯 `qt.gtimg.cn` 34 条、同花顺 `dq.10jqka.com.cn` 18 条、腾讯 `proxy.finance.qq.com` 7 条。静置期有 40 条扩展请求，抓包未记录 alarm 事件和响应正文。东财是静态证据支持的候选数据源，实际可用性和字段口径须经开发首日验收。告警语义、轮询频率和容量均为本方案的选择。

证据引自本仓库之外的原始材料，按绝对路径留档，仅供 owner 本机查阅：

- 静态分析：`/Users/yanggenxing/orca/workspaces/master/brittlestar/reports/爱盯盘-3.0.14-静态分析.md`
- 运行时报告：`/Users/yanggenxing/orca/workspaces/master/lobster/evidence/item-38-runtime/report.md`
- 逐请求清单：`/Users/yanggenxing/orca/workspaces/master/lobster/evidence/item-38-runtime/request-list.md`
- 抓包 JSON：`/Users/yanggenxing/orca/workspaces/master/lobster/evidence/item-38-runtime/network-capture.json`

第三方字段级契约见[接口契约索引](contracts/README.md)，以该目录为准，仅供适配器使用；引擎和领域层使用统一语义。

P0 是一个 localhost 单进程应用，包含沪深 A 股自选与分组、盘中批量报价、未复权日 K 和本地阈值提醒。引擎可以单独导入，进程关闭时停止盯盘。浏览器标签页关闭时，只要进程继续运行，已启用的提醒仍会评估并写入 SQLite。

需求与优先级见 [需求](../product/requirements.md)，实施顺序见 [Roadmap](../roadmap.md)。

## 分层与依赖方向

箭头表示源码依赖。`main` 是唯一生产装配入口。Web 通过同源 HTTP 消费状态，将来浮球走同一接口，脚本可以直接导入引擎入口或消费 HTTP。跨网络的消费者用 HTTP DTO，进程内消费者用引擎接口。

```text
apps/web ──同源 HTTP──▶ apps/local-server/http ──▶ packages/engine/index
                                                           │
                                                           ▼
                                                       engine/monitor
                                                           │
                                  ┌────────────────────────┼───────────────────┐
                                  ▼                        ▼                   ▼
                             engine/ports            engine/alerts       engine/history
                                  └────────────────────────┴───────────┬───────┘
                                                                       ▼
                                                                  engine/domain

apps/local-server/main ──▶ engine/index + local-server/http + packages/adapters
packages/adapters ──▶ engine/ports + engine/domain
```

禁止 `domain` 导入 `ports`、适配器、Node 平台 API 或第三方 SDK，禁止引擎导入 HTTP、SQLite、具体行情实现或 UI，禁止 `web` 和 `http` 导入行情适配器。数据源的字段、编码、请求参数和错误细节在其适配器内映射，领域只收到统一数据与错误。Node 的平台依赖和数据库连接均在外侧。

| 模块 | 职责 | 职责边界 | 依赖 | 使用方 | 对外接口 |
|---|---|---|---|---|---|
| `engine/domain.ts` | 标的、行情、分组、规则、事件、历史及其约束 | 纯类型和校验 | 无 | 引擎、适配器 | 领域类型、标的及数值校验 |
| `engine/ports.ts` | 外部行情、存储、时间、交易日历契约 | 描述可替换行为 | domain | 引擎、适配器、测试替身 | `QuoteSource`、`BarSource`、`MonitorStore`、`Clock`、`MarketCalendar` |
| `engine/monitor.ts`、`engine/index.ts` | 装配引擎、管理刷新和缓存、串行提交、发布状态 | 进程内用例接口 | domain、ports、alerts、history | HTTP、脚本、测试 | `createMonitor(deps, config): Monitor` |
| `engine/alerts.ts` | 阈值越界与连续样本策略 | 输入样本与规则，产出状态及事件的提案 | domain | monitor | `evaluateAlerts`、`ruleEvaluators` |
| `engine/history.ts` | 日 K 查询、缓存覆盖和清理策略 | 历史用例与保留政策 | domain、ports | monitor | `getDailyBars(query)`、`prune(now)` |
| `adapters/{eastmoney,sqlite,system}/` | 行情解码与限速、事务与迁移、系统时钟及交易日历 | 实现端口 | domain、ports、Node | main、适配器测试 | 东财行情/历史、SQLite 存储、系统时钟/日历的工厂 |
| `local-server/src/{main,http}.ts` | `main` 管生命周期和装配，`http` 校验请求与输出同源接口 | 启动与传输 | main 依赖引擎和适配器，http 依赖引擎入口 | Web、后续浮球和 HTTP 脚本 | `main` 启动命令、下文 HTTP 路由 |
| `web/src/` | 展示分组、报价与质量、提醒历史、日 K；提交用户操作 | 页面状态与呈现 | 同源 HTTP | 本地用户 | 自选页、单股日 K 和提醒入口 |
| `engine/extensions.ts`（后补） | 统一研究输入、产出信号和证据 | 只读的数据和批式执行契约 | domain | 后续研究任务、策略脚本 | `Enricher`、`Screener`、`Strategy`、`SignalSource` |

文件级归属见 [模块地图](module-map.md)。

## 领域模型

| 类型 | 关键字段 | 不变式 |
|---|---|---|
| `Stock` | `id: InstrumentId`、`exchange: SSE \| SZSE`、`code`、`name`、`currency: CNY` | `id` 为 `exchange:code`，代码保持六位字符串；同一市场代码唯一。P0 支持沪深普通 A 股，录入要求明确市场和代码，校验候选源返回的产品类型。若报价端点缺产品类型，适配器使用已验证的标的查询或限定有明确类型保证的代码范围。 |
| `Quote` | `stockId`、`last`、`changeBps`、`asOfMs?`、`receivedAtMs`、`sourceId`、`feedMode: current \| delayed \| unknown` | `last` 为万分之一人民币的安全整数或空值；`changeBps` 为相对昨收的基点或空值，`100` 表示 `+1%`。空值保留为空，禁止补零；交易所报价时间未知时保持未知。报价快照另带 `status: fresh \| stale \| unavailable \| closed`，`feedMode` 始终可见。 |
| `WatchGroup` | `id`、`name`、`orderedStockIds` | 组内去重，同股可跨组；全局最多 50 只、10 组。默认组保留。最后一组移除个股时，同一事务禁用该股规则并清除其评估状态。 |
| `AlertRule` | `id`、`version`、`stockId`、`kind: price \| changeBps`、`direction: up \| down`、`threshold`、`enabled` | 阈值与指标同单位；支持负涨跌幅，价格阈值必须大于零；编辑或切换启用状态递增 `version`。每股至多四条规则，启用要求该股仍在自选。 |
| `AlertEvent` | `id`、`ruleId`、`ruleVersion`、`stockId`、`quoteAtMs`、`observedValue`、`threshold`、`direction`、`sourceId`、`createdAtMs` | 事件不可变，唯一键 `(ruleId, ruleVersion, sourceId, quoteAtMs)`；保留触发时的值和阈值，规则删除后仍可查看。 |
| `Bar` | `stockId`、`period: 1d`、`tradeDate`、`open/high/low/close`、`volumeShares?`、`adjustment: none`、`sourceId` | `tradeDate` 为上海时区交易日，日线属于已收盘交易日，OHLC 与报价同单位且满足 `low ≤ open, close ≤ high`。成交量按股，缺失为空；先确认源单位再映射。同一来源、标的、周期、复权和交易日唯一。 |
| `Position`（P2） | `stockId`、`quantityShares`、`averageCost`、`updatedAtMs` | 手工长仓，股数为非负整数，持仓时均价大于零；市值、盈亏由报价推导。P0 无持仓表和界面。 |

## 接口契约

以下是签名与约束。版本 1 面向单用户单进程，所有读结果均为调用方可安全持有的只读快照。业务时间使用 Unix 毫秒和 `Asia/Shanghai` 交易日。适配器只输出已校验的统一值。

```ts
type Result<T, E> = { ok: true, value: T } | { ok: false, error: E }
type FetchIssue = {
  kind: 'timeout' | 'rate-limited' | 'unavailable' | 'bad-payload' | 'unsupported'
  retryAfterMs?: number
}
type QuoteOutcome = Result<{ stock: Stock, quote: Quote }, FetchIssue>
type BarQuery = { stockId: InstrumentId, from: TradeDate, to: TradeDate }

interface QuoteSource {
  readonly sourceId: string
  fetchQuotes(ids: readonly InstrumentId[], signal: AbortSignal):
    Promise<ReadonlyMap<InstrumentId, QuoteOutcome>>
}
interface BarSource {
  readonly sourceId: string
  fetchDailyBars(query: BarQuery, signal: AbortSignal):
    Promise<Result<{ bars: readonly Bar[], coveredFrom: TradeDate, coveredThrough: TradeDate }, FetchIssue>>
}
interface BarStore {
  readBars(query: BarQuery, sourceId: string): BarCache
  writeBars(bars: readonly Bar[], coverage: { stockId: InstrumentId, sourceId: string, from: TradeDate, to: TradeDate }): void
}
interface Clock {
  nowMs(): number
  after(delayMs: number, task: () => void): () => void
}
interface MarketCalendar {
  sessionAt(nowMs: number): { date: TradeDate, phase: 'open' | 'closed' | 'unknown',
    sessionStartMs?: number, nextOpenMs?: number }
  lastClosedTradeDate(nowMs: number): TradeDate | undefined
}
interface Monitor {
  start(): void
  stop(): Promise<void>
  snapshot(): MonitorView
  subscribe(listener: (view: MonitorView) => void): () => void
  dispatch(command: MonitorCommand): Result<void, CommandError>
  refresh(): Promise<MonitorView>
  getDailyBars(query: BarQuery): Promise<BarView>
}
```

- `fetchQuotes` 对每个请求标的返回一个结果，缺项视为 `bad-payload`，额外结果丢弃。同一轮可同时包含成功和失败。已识别但停牌或缺行情的标的可返回 `Stock` 与空价 `Quote`，UI 显示无报价，提醒不评估。`fetchDailyBars` 仅为可以确认覆盖的区间返回成功，确认为停牌、上市前或休市的空区间可以缓存。截断、缺页或无法判定覆盖时返回错误。两种网络调用接受取消，单轮通用超时由引擎设置，限流与供应商批次大小由对应适配器落实。
- `PersistedState` 含标的、分组、规则、最新报价和最近最多 100 条事件。`WriteSet` 含这些表的显式新增、更新、删除及历史批次，`commit` 原子完成或抛存储错误。`BarCache` 含 `bars` 与已覆盖区间。每个成功历史请求将数据与覆盖一起写入。SQLite 不可用时启动失败并提示，运行中失败时保留上次已提交快照并将状态标为降级。
- `MonitorCommand` 带明确的 `op` 和必要字段，覆盖 `addStock(groupId, stockId)`、`removeStock(groupId, stockId)`、`saveGroup(id?, name)`、`deleteGroup(id)`、`saveRule(rule)`、`deleteRule(id)`。自选可先以市场和代码保存为待验证，首个有效标的结果补名称。`CommandError` 为 `invalid | not-found | conflict | storage`。配置命令、规则状态变更和报价提交由单引擎同步串行执行，网络期间仍可编辑，返回后按当前自选和规则评估。
- `MonitorView` 含 `revision`、分组与标的、逐股报价含新鲜度、`session`、`refreshStatus`、规则、最近 100 条事件。`BarView` 含日线、覆盖区间和 `status: complete | partial | unavailable`。`subscribe` 注册时同步给当前状态，后续在提交或状态变化后推送，返回取消函数；侦听者异常与引擎评估隔离。`stop` 取消定时和在途网络，等待其退出后由 `main` 关闭数据库。`start` 幂等。
- `evaluateAlerts(rules, quote, previous, session): { nextStates, events }` 为纯计算。`RuleEvaluator(prev: Quote, next: Quote, rule: AlertRule): number | undefined` 通过 `kind` 注册，越界时返回用于比较的当前指标值，否则返回空。绝对涨跌幅规则据此可在事件中记录实际用于比较的绝对值。越界判定、连续性检查和事件提交各有单一归属。
- 同源 HTTP 为 `GET /api/state`、`POST /api/commands`、`POST /api/quotes/refresh`、`GET /api/stocks/{stockId}/bars?days=120`。日 K 路由为只读；响应包含 `bars`、`coverage`、`missing` 与 `unavailable`，失败时保留已缓存结果。业务错误映射为 400/404/409/503，报价或历史的部分失败由响应中的业务状态表达。`GET /api/state` 每 5 秒读取引擎快照，无远程行情请求。初版传全量状态，限制为 50 只标的和 100 条最近事件。UI 自行负责显示格式，阈值解析与校验由服务端统一确认。

## 刷新与提醒数据流

1. 进程启动加载 SQLite 状态。报价缓存恢复为待刷新，规则的比较基线从空开始。`Clock` 按 `MarketCalendar` 驱动单轮调度。开市时启动即刷新，之后上轮结束后等待 20 秒。午休、收市、周末或休市跳到下一开市；日历覆盖未知时只允许手动刷新。相同时间到来的定时与手动操作合并到同一个 Promise。手动同样遵守距上次轮询开始至少 20 秒及当前退避。
2. 引擎以所有分组、启用规则的标的去重形成集合。适配器对其拆批、校验响应、归一化数值和时间，单轮超时 8 秒。报价优先，日 K 请求单飞，同一适配器从低并发起步；遇 429 遵循供应商建议等待时间。鲜度监测与轮询用同一时钟，轮询中也可推送状态。
3. 只接受当前自选内的结果。同一来源已有供应商时间时，拒绝更早时间及无时间的后续结果覆盖；同时间戳只刷新本次请求状态，保留原有效样本，不推动提醒。异常、缺项、旧报价或停牌保留上次有效值并标示逐股原因；没有旧值时标为 `unavailable`。时间未知或来源延时口径未知时，报价可以展示并标注，提醒挂起。收市展示最后报价并标为 `closed`；开市时距供应商时间超过 60 秒或该时间早于本交易段的样本标为 `stale`。开市时允许展示有延时或时间未知的报价，其状态与时间口径需同时显示。
4. 引擎对候选缓存运行提醒评估。允许触发的样本必须为口径已确认的 `current`、指标非空、报价时间在当前连续交易段内、评估时刻仍处于该段开市时间，且 `0 ≤ now - asOfMs ≤ 60s`。首个样本仅建基线，上穿为 `previous < threshold && current >= threshold`，下穿反向，回到严格另一侧才能再次触发。重启、规则改版、供应商切换、切换连续交易段或逐股失败/过期均清基线。相同时间戳不会触发，也不为提醒延长鲜度。
5. 在同一 SQLite 事务写入接受的报价与新事件，提交后才推进内存缓存和规则基线，再向订阅者推送新 `revision`。唯一键避免重复事件，进程重启后的首个样本只建基线。事务失败时保留上次已提交数据，清理相关基线并广播降级状态，恢复后重新建基线。Web 读到新状态即可显示提醒与历史；P1 可由打开的 Web 客户端按事件 ID 发系统通知。
6. 单股缺项只影响该股，批次级 429 或整轮失败按 20、40、80、160、300 秒逐步退避，并取与 `Retry-After` 的较大值；有成功批次且无批次级限流时恢复正常间隔。重新计算状态时以供应商时间判断鲜度。收到过期行情、429 或部分失败时，UI 同时显示最后有效报价和故障状态。

交易日历使用本地沪深交易日表，普通连续交易时段为上海时间 `[09:30, 11:30)`、`[13:00, 15:00)`，覆盖未来开市日期才自动调度，配置需逐年更新。手动刷新可在闭市执行一次，仍按相同限速并保持提醒关闭。行情时间采用适配器确认的供应商口径，浏览器时区只影响显示设置。

## 本地存储与容量

- SQLite 单文件（WAL 模式），启动执行编序迁移。表为 `stocks`、`watch_groups`、`watch_group_items`、`alert_rules`、`alert_events`、`latest_quotes`、`bars`、`bar_coverage`。报价只保留每股最新值；删除最后自选成员时可清除对应快照。P0 无逐笔和分时落盘。
- 日 K 按单股、来源和上海自然日期范围查询，请求裁剪到与最近 730 个自然日的交集，默认取最近 120 个自然日；将 `to` 截至最近已收盘交易日。只向供应商请求缺失覆盖或已到期的近期区间。失败时返回已缓存段并标明缺口。最新已收盘日短暂缺数据时保留缺口供后续补抓，已确认完整的最近 5 个交易日缓存 24 小时后在用户下次请求时重新校验。来源切换分开保存和查询，旧源历史不会静默拼接到新曲线。
- 日 K 保留最近 730 个自然日并全库封顶 30,000 根。50 只沪深股票 × 每年约 250 个交易日 × 2 年约为 25,000 根，属规划估值。提醒保留 90 天且最多 10,000 条，满额按时间及 ID 删最早记录。启动、历史写入时做条数限额，按上海日期每日执行日期清理，清除或拆分受删行影响的覆盖记录，避免已删历史被判作仍在缓存。分批删除，空页由 SQLite 后续写入复用；配置和规则永久保留。
- 用 32 MiB 作为数据库及 WAL 的工程观测线。历史行按含索引每行约 150–300 字节估算为 4.5–9 MB，事件再预留约 2–4 MB，页空闲和 WAL 另计。验收用合成数据量测磁盘占用，日常做 WAL checkpoint。需要收缩文件时停写并备份后离线压缩。单机备份用 SQLite backup 或关闭进程并 checkpoint 后复制。

## 技术选型

| 部位 | 首选 | 备选 | 选择依据 |
| --- | --- | --- | --- |
| 前端 | TypeScript + Vite + 原生 DOM/CSS，日 K 用 Canvas 并提供键盘可访问的 OHLC 文本 | React + 图表库 | 只需自选页和详情区，静态构建由同一 HTTP 进程托管。 |
| 后端 | Node.js 24 LTS、TypeScript、内置 `node:http` 和 `fetch`，npm workspaces | Fastify | 四条业务路由，单机运行，`tsc` 类型检查，`node:test` 执行测试。 |
| 存储 | 内置 `node:sqlite`、WAL、单连接 | `better-sqlite3` | 省去额外编译安装，锁定实测可用的 Node 24 补丁版本。短事务与小批清理适合单进程。 |
| 调度 | 引擎时钟端口，系统端用递归 `setTimeout` 和本地交易日表 | 系统定时器负责唤起本地进程 | 假时钟可测，自动及手动刷新共用限速与去重。首版由用户启动服务，休眠恢复后按实际开市状态重算。 |

首选的最终确认理由与端口-适配器分层的取舍见 [ADR-0001](../adr/0001-web-first-ports-and-adapters.md)。

## AI 与量化扩展接口

这些接口现在定契约，按 [Roadmap](../roadmap.md) 次序实现。研究任务和盯盘评估共享统一标的及行情语义，各自管理执行频率。`ResearchInput` 含 `id`、`text`、`publishedAtMs?`、`availableAtMs`、`sourceRef`；`Enrichment` 含 `kind: summary | rating | event`、结果文本或结构化字段、证据引用、生成器版本。评级附口径，事件附发生时间或显式未知。`Signal` 含 `id`、`producerId`、`stockId`、`asOfMs`、`availableAtMs`、`kind`、`evidenceRefs` 与版本。

```ts
interface Enricher {
  enrich(input: ResearchInput, kinds: readonly EnrichmentKind[], signal: AbortSignal):
    Promise<readonly Enrichment[]>
}
interface Screener {
  screen(universe: readonly Stock[], ctx: ResearchContext, signal: AbortSignal):
    Promise<readonly Candidate[]>
}
interface Strategy {
  readonly id: string
  readonly version: string
  evaluate(frame: MarketFrame, state: StrategyState):
    { signals: readonly Signal[], nextState: StrategyState }
}
interface SignalSource {
  read(query: { after?: string, throughMs: number, limit: number }, signal: AbortSignal):
    Promise<{ signals: readonly Signal[], nextCursor?: string }>
}
```

- AI 摘要、评级、事件抽取挂在 `Enricher`。输入采集、模型调用与模型特有字段收在外侧适配器，模型输出验证通过后才进入展示或可选信号源。模型延时不占报价轮询。
- `Screener` 做候选筛选，输入 `ResearchContext` 中提供 `readBars(query)`、`asOfMs` 与数据集版本，候选含 `stockId`、排序值、理由及证据。盘中和离线可替换数据集。`Strategy` 接收按时间排序的只读 `MarketFrame` 和可序列化状态，由实盘采样或回测驱动同一函数。离线回放按 `availableAtMs` 截断输入，显式固定历史快照版本、复权、费用及撮合约定。P0 的日 K 缓存适合小规模回放样例，全市场回测需另接历史面板。
- `SignalSource` 用于外部研报、AI 或量化信号的统一只读接入。按 `(availableAtMs, id)` 稳定分页，`throughMs` 是包含式可见时间上限，游标由实现定义且为独占下一页起点。信号消费方按 `id` 幂等；通知策略由后续产品选择，P0 的价格提醒只订阅有效行情。

## 设计自查

1. UI 到适配器的直连为零。`apps/web` 只调用同源 HTTP，`http.ts` 只调用 `Monitor`，`main.ts` 负责装配适配器。
2. 领域层第三方 SDK 导入为零。`domain.ts` 使用内建类型和纯校验，行情解码、SQLite 及后续模型 SDK 均在领域外。
3. 已逐项核对 [模块地图和三份改动清单](module-map.md)，其中的文件均在目录树中，三个场景的调用方向符合上面的依赖图。这里只核验设计，实际 import 检查随第一阶段工程验收。

若将东财换成另一家数据源，只新增或替换行情适配器及其样本测试并调整 `main.ts` 装配，使用假端口的引擎、提醒、存储和 HTTP/UI 契约测试可原样运行。

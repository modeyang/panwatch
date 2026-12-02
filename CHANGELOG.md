# 更新记录

## 未发布

- 更新 [#13](https://github.com/modeyang/panwatch/issues/13) 东财报价主机顺序：`push2` → `push2delay2` → `push2delay`，仅对 unavailable/timeout 的未成功标的尝试后续主机，不因 bad payload 或限流重复请求。依据 12-02 11:10–11:13 本机盘中对照：push2delay 0/6、push2 6/6、push2delay2 6/6；K 线 push2his 未动。
- 按实际成功主机标口径：push2 为时效差 ≤5 秒才 current，缺少/超龄/未来时间降级 delayed；两个 delay 主机一律 delayed；可识别之外为 unknown。单测验证 host failover 顺序、5 秒口径边界；B 不变。
- 真服务 A 验收（11:18–11:22，3 标的、6 次手动刷新）：`ok/fail=0/3、3/0、3/0、3/0、3/0、3/0`，达到 5/6。首轮失败为 `bad-payload`；其余 5 轮成功。最新茅台报价 `f124=2026-12-02T03:22:15Z`，本地接收 `11:22:16.810 CST`，时效差 1.810 秒，`feedMode=current`、`status=fresh`。
- C 截图：`docs/design/screenshots/quote-fresh-current-1280.png`，三行报价显示“新鲜 / 实时口径”。验证：`npm run typecheck` 及 `npm test`（84 项）通过。
- 文件：`CHANGELOG.md`、`docs/adr/0001-web-first-ports-and-adapters.md`、`docs/design/screenshots/quote-fresh-current-1280.png`、`packages/adapters/eastmoney/{index.ts,index.test.ts}`。

- 修复 [#13](https://github.com/modeyang/panwatch/issues/13) 盘中验收缺陷：东财报价/K线与腾讯报价/K线请求加入桌面 Chrome UA、来源 Referer；空响应及连接重置归类为带 `httpStatus: empty-reply` 的 unavailable，不混为 timeout；报价失败保留提醒基线，仅未知时间、早于当前交易段的旧时间或数据源变化清空，禁用/删除规则清理其基线；报价 fresh/stale 只看开市时行情时间差 0–60 秒，口径徽标独立显示。未加重试、退避层或 HTTP/领域字段。
- 更新断言：`quotes.test.ts` 中 unknown/delayed 从 stale 改为 fresh，并新增未来时间、60 秒边界及 60 秒以上仍按时间判定；原因是 feedMode 只表述报价口径，不能推翻其 asOf 时效。新增 `alerts.test.ts` 成功样本→取数失败→恢复后跨越阈值仍触发测试；东财/腾讯请求头与 empty-reply/timeout 区分及两类 K 线 UA/Referer 测试。
- 验证：`npm run typecheck`、`npm test`（83 项通过）；GitHub CI 两项通过；PR https://github.com/modeyang/panwatch/pull/28；UI 截图 `docs/design/screenshots/quote-fresh-unknown-1280.png`。A 的实际验收尚未达标：主服务连续六轮为 `3/0, 3/0, 3/0, 0/3, 0/3, 0/3`；直连同一 push2delay 适配器六轮为 `3/0, 0/3, 0/3, 0/3, 3/0, 0/3`（格式 `ok/fail`）。失败各标的均带 `unavailable/httpStatus=empty-reply`；请求头测试通过，但目标源仍有间歇空回复，不能据此宣称满足 ≥5/6。
- 文件：`CHANGELOG.md`、`docs/adr/0001-web-first-ports-and-adapters.md`、`packages/adapters/{eastmoney, tencent}/` 行情适配器与测试、`packages/engine/src/{alerts,quotes}.ts` 与测试、截图。

- 完成 [#26](https://github.com/modeyang/panwatch/issues/26)：日 K 空态占位、无标的时禁用提醒表单入口并提示，规则显示代码及名称，名称缺失时显示代码。
- 验证：`npm run typecheck`、`npm test` 78 项通过；真实服务使用临时数据库和腾讯行情验证两只标的及提醒规则；截图见下列文件。行情口径未知，截图仅记录当时状态。
- 文件：`CHANGELOG.md`、`apps/web/index.html`、`apps/local-server/src/alerts-http.test.ts`、`docs/design/screenshots/empty-state-issue26-1280.png`、`docs/design/screenshots/stocks-rules-issue26-1280.png`。

- 完成 [#24](https://github.com/modeyang/panwatch/issues/24)（父 [#11](https://github.com/modeyang/panwatch/issues/11)）：给 `apps/web/index.html` 内联一份零依赖样式，把裸 HTML 做成可交付盯盘界面——页面标题/区块卡片/行三级层级，涨红跌绿 `--up:#cf2a2a` / `--down:#17864b`，状态徽标（fresh 蓝、stale 琥珀、closed 灰、unavailable 淡红）与口径徽标（实时灰、延时紫、未知青灰）各一色系，数字右对齐 + `tabular-nums`，粘性表头 + 斑马纹 + 行 hover，空态引导 + 加载态「刷新中…」+ 可见错误条，≥1024px 双栏、≤640px 单列并横向滚动表格。
- 复审修 5 处：#24 事件表改显示规则快照可读描述（`600519 贵州茅台 价格 上穿 1475.00 元`，事件本就存 stockId/kind/direction/threshold，规则删后仍可读），事件表独占整行不再裁列，报价表改 4 列两行（价格/涨跌幅、状态/行情时间）避免挤压，移动端三个表格都带「可左右滑动查看更多列」提示，左右两栏等宽（左自选+提醒、右日 K），去掉与刷新计数重复的绿色「操作成功」条。
- 验证：`npm run typecheck` 通过、`npm test` 78 项通过；真服务 `PORT=8848`（腾讯源）实测加 600519/000001/300308、刷新成功 3 只、日 K 80 根、建 1 条规则；涨跌实测 `+2.90%`→`rgb(207,42,42)`、`-0.77%`→`rgb(23,134,75)`；事件表在 1280 宽下 `table 1189px ≤ 容器 1191px`（无裁切），左栏 843px / 右栏 700px；四张截图见 `docs/design/screenshots/`。
- 限制：截图时点为 2026-12-02 09:33–09:37（已开盘），行情 1 分钟级延时故状态多为「过期」；提醒事件的 2 条历史由引擎配合假时钟在开盘时段生成后入库，非真实盘中穿越。
- 文件：`CHANGELOG.md`、`apps/web/index.html`、`docs/design/screenshots/{dashboard-desktop-1280,dashboard-mobile-390,empty-state-1280,error-bar-1280}.png`。

- 核对 [#10](https://github.com/modeyang/panwatch/issues/10) 七项验收，补齐午休、乱序、时间未知和 SQLite 提交失败恢复测试；乱序报价不再清空提醒基线，提交失败时页面显示降级。
- 验证：`npm run typecheck`、`npm test`（78 项）；使用可延迟外键注入真实 SQLite COMMIT 失败；未验证真实盘中行情。
- 文件：`CHANGELOG.md`、`apps/local-server/src/{alerts-http.test.ts,http.ts}`、`apps/web/index.html`、`packages/engine/src/{alerts.test.ts,quotes.ts}`。

- 完成 [#21](https://github.com/modeyang/panwatch/issues/21)：延时及未知口径报价可参与同交易段提醒，事件存储并展示口径；旧事件迁移为未知口径，跨交易段旧报价仍清除基线。
- 验证：`npm run typecheck` 通过，`npm test` 72 项通过，覆盖未知和延时触发、跨交易段、事件去重和旧表迁移；真实盘中供应商时效未验证。
- 文件：`CHANGELOG.md`、`apps/local-server/src/alerts-http.test.ts`、`apps/web/index.html`、`docs/adr/0001-web-first-ports-and-adapters.md`、`packages/adapters/sqlite/store.ts`、`packages/engine/src/{alerts.ts,alerts.test.ts,domain.ts}`。

- 完成 [#9](https://github.com/modeyang/panwatch/issues/9)：价格和涨跌幅上穿/下穿规则、进程内调度评估、不可变事件历史及 90 天/10,000 条裁剪；最后归属移除时事务内禁用规则并清理基线。
- 验证：`npm run typecheck` 与 `npm test`；夹具驱动本地 HTTP 和调度测试验证无页面时事件入库，覆盖重启、事务回滚、保留裁剪和边界穿越。
- 限制：默认行情源的时效口径未确证，按既有规则暂停提醒；夹具测试不代表真实盘中行情已验证。
- 文件：`CHANGELOG.md`、`apps/local-server/src/{http.ts,main.ts,alerts-http.test.ts}`、`apps/web/index.html`、`packages/adapters/sqlite/store.ts`、`packages/engine/src/{domain.ts,ports.ts,quotes.ts,alerts.ts,alerts.test.ts}`。

- 完成 [#8](https://github.com/modeyang/panwatch/issues/8)：日 K 保留最近 730 天、全库最多 30,000 根；裁剪与覆盖收缩同事务，来源隔离并在页面显示。
- 验证：`npm run typecheck` 通过，`npm test` 61 项通过；30,001→30,000 根，重复裁剪 0 根；真实腾讯源 600519 首次 80 根、第二次无新请求；合成容量数据库 3,616,768 字节、WAL 6,320,112 字节。
- 限制：满额时最旧被补抓的 Bar 可能再次被裁掉，缺口继续显示；容量结果仅为单次合成样本。
- 文件：`CHANGELOG.md`、`apps/local-server/src/bars-http.test.ts`、`apps/web/index.html`、`docs/adr/0002-daily-bar-cache.md`、`packages/adapters/sqlite/{store.ts,prune.test.ts}`、`packages/engine/src/{history.ts,history.test.ts,ports.ts}`、`scripts/bar-capacity.ts`、`tsconfig.json`。

- 完成 [#7](https://github.com/modeyang/panwatch/issues/7)：日 K 首次加载与离线缓存。东财 `klt=101&fqt=0` 未复权日 K 适配器、`bars`/`bar_coverage` SQLite 缓存、按缺口补抓的 history 用例、`GET /api/stocks/{stockId}/bars?days=120` 与可键盘访问的 OHLC 表。
- 验证：`npm run typecheck` 通过；`npm test` 58 项通过。夹具实测请求：全覆盖 0 次；单缺口 1 次 `2026-11-28..12-01`；双缺口 2 次 `11-24..11-26`、`11-29..12-01`；收盘前 0 次；收盘后 1 次 `12-01..12-01`。
- 真服务实测（2026-12-01 已收盘）：东财源返回 `bars:0`、`missing:2026-08-04..2026-12-01`、`unavailable:true`（东财 kline 主机 Empty reply）；腾讯源与 auto 均返回 `bars:80`、`coverage:[2026-08-04..2026-12-01]`、`missing:null`、`unavailable:false`，auto 第二次请求命中缓存。
- 口径：价格万分之一元；东财成交量单位未确证，东财源 `volumeShares` 恒 `null`；腾讯备源以同响应成交额确证单位为手，×100 存股；当天是否收盘用 #6 `MarketCalendar.sessionAt`/`isOpen` 判定，当日 15:00 后才允许含当天。
- 日 K 源选择：`PANWATCH_BAR_SOURCE=eastmoney|tencent|auto`（默认 auto，先东财、失败或空结果再腾讯）；auto 的 sourceId 跟随最近成功源，缓存与覆盖仍按源隔离。
- 限制：停牌/上市前空区间保留为缺口，不冒记覆盖；不含 #8 的保留裁剪与覆盖过期策略。
- 范围：`apps/local-server/src/{main,http,bars-http.test}.ts`、`apps/web/index.html`、`docs/adr/0002-daily-bar-cache.md`、`docs/design/architecture.md`、`packages/adapters/eastmoney/{index.ts,kline.test.ts,fixtures/README.md,fixtures/kline-invalid.json,fixtures/kline-synthetic.json}`、`packages/adapters/tencent/{index.ts,kline.test.ts,fixtures/README.md,fixtures/kline-600519.json,fixtures/kline-invalid.json}`、`packages/adapters/sqlite/store.ts`、`packages/adapters/sqlite/store.test.ts`、`packages/engine/src/{domain,ports,history,history.test}.ts`。

- 完成 [#5](https://github.com/modeyang/panwatch/issues/5)：手动刷新接入东财 push2 批量报价（腾讯 QT 作最小备源，`PANWATCH_QUOTE_SOURCE=tencent` 切换），逐股显示名称、最新价、涨跌幅、行情时间、状态徽标与失败类别；成功才覆盖、失败保留上次有效值，首个有效结果补全名称并把待验证标的转 `active`。
- 验证：`npm run typecheck` 通过；`npm test` 40 项通过；2026-12-01 16:01（北京时间，收市后）真实刷新 3 只全部成功并标注 `closed`；网络不可达/超时/429/非 JSON 四种演练均保留旧值并给出对应失败类别；重启进程后报价与名称仍在。
- 口径：价格万分之一元、涨跌幅基点、Unix 毫秒 + `Asia/Shanghai`；东财实时授权未确证，`feedMode` 默认 `unknown`，因此盘中也不标 `fresh`；`fresh` 只要求行情时间落在当前交易段且与本地时间差 0–60 秒内。
- 限制：无交易日历，节假日按周末口径判 `closed`（#6）；只有手动刷新，没有轮询（#6）；429 的 `retryAfterMs` 只用来停止本轮后续批次，跨轮退避随 #6 调度一起做；腾讯备源未做限速与批次优化。
- 文件：`packages/engine/src/{domain,ports,quotes,quotes.test}.ts`、`packages/adapters/eastmoney/{index.ts,index.test.ts,fixtures/}`、`packages/adapters/tencent/{index.ts,index.test.ts,fixtures/}`、`packages/adapters/sqlite/{store,store.test}.ts`、`apps/local-server/src/{main,http,quotes-http.test}.ts`、`apps/local-server/src/http.test.ts`、`apps/web/index.html`、`docs/design/{architecture,module-map}.md`、`CHANGELOG.md`。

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

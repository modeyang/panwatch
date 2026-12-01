# B. 东方财富字段语义字典

**证据准则：**字段定义来自 3.0.14 源码如何命名、计算/显示和格式化，以及公开真实样本；若只有字段名而没有明确上下游口径，标“未确证”。样本：`samples/eastmoney_ulist.json`、`eastmoney_clist.json`、`eastmoney_kline.json`、`eastmoney_trends2.json`。压缩文件定位：`assets/WedopEtv.js:3` 把报价字段转为业务属性；`assets/DTFuYCpZ.js:33` tooltip 用途；K线构造 `assets/WedopEtv.js:5` 固定串 `function Si`；`background/background.js:14` 限定content推送字段。

## ulist / clist 股票行情字段

| 字段 | 原始类型与业务语义 | 证据 / 置信度 |
|---|---|---|
| `f1` | 数字；当前请求中扩展并不用于业务，只列入原始字段集。 | 真实样本含该整数；含义**未确证**。 |
| `f2` | 数字；最新价/当前价，人民币证券显示价格单位元/股；指数则点位。数字可能null或缺失。 | 转成 `price`，详情用作价格；`assets/WedopEtv.js:3` 固定串 `price:Number.isFinite`；`assets/DTFuYCpZ.js:33` tooltip；高置信度名称/语义，跨资产单位须按证券类型区分。 |
| `f3` | 数字；当日涨跌幅，百分数数值（如 `-0.29` 表示 -0.29%，不是 -29%）。 | 字段直接转 `changePercent`，渲染加 `%`；`WedopEtv.js:3`、`DTFuYCpZ.js:33` 固定串 `changePercent`、`toFixed(2)`；高置信度。 |
| `f4` | 数字；样本可见-0.03；通常为涨跌额但客户端未直接映射该字段。 | 含义**未确证**，不要先写为稳定业务契约。 |
| `f5` | 整数样本423346；成交量。手数/股等单位口径未由扩展验证。 | 字段只请求作图；单位**未确证**。 |
| `f6` | 数字样本428807394；东财通用行情通常表示成交额；源码映射`volume`，所以内部名与东财字段口径疑似有误导。 | 样本字段存在，代码 `volume:Number(t.f6)`（`WedopEtv.js:3`）。本扩展中字段命名不一致，成交额/量的口径**标未确证**，复刻应保留原字段名并另行校验。 |
| `f12` | 六位代码字符串；不可作为整数，否则前导零丢失。 | 映射 `code`，用作代码语义；`WedopEtv.js:3` 固定串 `String(t?.f12`。高置信度。 |
| `f13` | 数字市场/证券类型码：`0`/`1` 为深/沪股票市场码；更广泛的特殊市场码还包括ETF、港股、指数、商品等。不要只按首位构造所有资产。 | 业务构造`${f13}.${f12}`，ETF/特殊类型有额外分支；`DTFuYCpZ.js:33` 固定串 `f13`、`116`、`134`。常见A股0=深、1=沪由证券样本/代码路径确认；完整枚举**未确证**。 |
| `f14` | 名称/展示名字符串，例如“浦发银行”“工商银行”。 | 输出 `name`、通知名；`WedopEtv.js:3`、`background/background.js:14` `Cr`。高置信度。 |
| `f20` | 大数值，样本339,719,550,660；UI源码用于映射 `marketValue` / `totalMarketCap`，看似流通/总市值类估值量。 | 名称和消费代码能确认用于市值排序/权重，但自由流通还是总市值、单位元还是千元，API字段实际口径**未确证**。不要直接假定为人民币元。 |
| `f25` | 数字；映射到 `ytdChangePercent`，年初至今涨跌幅。 | `WedopEtv.js:3` 固定串 `ytdChangePercent:Number(t?.f25)`。字段单位百分数推断可靠，累计日期锚点口径**未确证**。 |
| `f124` | 数字；更新时间Unix秒（样本1796095425约2026-12-01）；扩展乘1000作 Date，并依据报价过期15日判定。 | `WedopEtv.js:3`、`DTFuYCpZ.js:33` 固定串 `f124` 与 `c*1e3`；高置信度秒级。 |

注意：返回某字段仅当 caller 请求含字段时才会出现。扩展的桌面悬浮窗消息精简保留 `f2,f3,f12,f13,f14,f124`，不会透传上述所有原始字段（`background/background.js:14` 固定串 `Cr(e)`）。不要把外层 envelope 的 `rt`（服务端响应/时间版本标记）与行情项 `f124` 混为一谈。

## secid 市场码

东财 `secid` 格式 `市场前缀.证券代码`。本扩展明确将常见上海6位代码格式化为 `1.XXXXXX`，深市/北交所路径多为 `0.XXXXXX`；指数通过 `1.000001`、`0.399001` 等实样构造。基金商品、港股使用`116`、`100`、`105`等特殊业务前缀；不应强行二分0/1。相关证据：基金代码转化函数 `assets/B4g_h3Tx.js:1` 固定串 `function zm(e)`；市场逻辑 `assets/WedopEtv.js:3` 固定串 `function gt`、`function Mu`；功能输出代码分支 `assets/WedopEtv.js:3` 固定串 `var ei`；图表标的判断 `assets/DTFuYCpZ.js:33` 使用 f13类型。**未确证项：**完整交易所/品种码字典；所给样本仅对沪深现货/指数请求确认少数值。

## 时间戳、时区与日历

- `f124` 是Unix秒，乘1000转JavaScript毫秒时间；JavaScript `Date` 默认按客户端本机时区显示。扩展对中国A股会用 `Asia/Shanghai` 算市场时段，但格式化报价时间的展示有本地时区调用（`assets/DTFuYCpZ.js:33` 固定串 `new Date(c*1e3)`）。因此“来源瞬时UTC绝对时间”可靠，“用户看到的本地时钟”取决于设备时区；不要直接把 `f124` 当毫秒或字符串日期。
- `trends2.data.trends` 每项是压缩逗号字符串；静态实现按日期beg=end查询，在显示侧逐条拆分（`assets/WedopEtv.js:5` 固定串 `async function Kh`；`assets/DTFuYCpZ.js:33` 固定串 `for(const M of n.data?.trends`）。`data.time` 是大数字但单位/epoch口径未确证；时间字符串槽位与时区需复核。交易时段以市场日历判断，而不是取机器本地时区简单判断。
- K线行 `data.klines[]` 是形如 `YYYY-MM-DD,open,close,high,low,volume,amount,change,changePercent` 的字符串；当前样本第一个行为9项。源码请求fields2包含 `f51,f52,f53,f54,f55,f56,f57,f59,f61`，第八/第九槽意义可由序列字段名推得，但对价量/变动单位不能无条件套用普通股票；具体可依样本读取原串。

## 有意保留未确证项

1. `f1`含义。
2. `f4`口径。
3. `f5`数量单位。
4. `f6`成交额/成交量单位及源码内部名冲突。
5. `f13`完整类型码表。
6. `f20`市值口径与倍率。
7. `f25`统计日锚细节。
8. `trends2.data.time`的数值单位及 `trends[].f51...` 的时区规范。
9. 极端市场或停牌返回 `f2` 的统一语义。
10. 前复权K线历史价格与当日快照的对齐口径。

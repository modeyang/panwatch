# 爱盯盘 3.0.14 复刻规格包

对象：Chrome MV3 扩展 `hmkhfephfjheodabgomnanpbmbjbepni/3.0.14_0`。只读源码 + 公开行情少量取样，未登录、未运行扩展、未访问带登录态的数据接口。

## 交付

- [A. 行情接口契约](A-行情接口契约.md) — 12个接口（含腾讯报价）、请求参数、真实响应结构、批量上限、错误/空数据、建议TTL
- [B. 字段语义字典](B-EF字段语义.md) — 东财 `f*` 字段、secid 市场码、时间戳/时区
- [C. 悬浮窗状态机与消息协议](C-悬浮窗状态与消息.md) — 消息类型/方向/payload、状态流、节流去重
- [D. 提醒引擎规格](D-提醒引擎.md) — 规则结构、比较符、交易时段、冷却、通知id、历史与降级
- [E. 存储 Schema](E-存储Schema.md) — chrome.storage local/sync/session 与 localStorage 全表、迁移和容量风险
- [附录：复核与请求审计](附录-复核与请求审计.md) — 随机5条回源、未确证计数、请求总量与越限说明

## 取样

`samples/` 存每次请求的脱敏响应摘要；未存 cookie/token/二维码。主要：

- `eastmoney_ulist.json` — 空与成功两种 envelope
- `eastmoney_clist.json` — 板块成分
- `eastmoney_kline.json` — 连接失败、空数组、100根成功
- `eastmoney_trends2.json` — 分时114条
- `tencent_bath.json` — 迷你分时批量
- `tencent_fundflow.json` — 资金流排行
- `10jqka_distribution.json` / `10jqka_chart_limit_up_minute.json` — 市场宽度与涨停分钟图
- `fundgz.json` — 当前返回HTML，无 `jsonpgz`
- `fund_position.json` — 基金季报持仓
- `fund_archive.json` — 基金历史持仓脚本包裹
- `tencent_quote.json` — GBK 88字段报价

## 复核结论

- 总请求 38 次；东财 K 线 7 次，超过单接口≤5的要求 2 次，这是本次唯一明确越限项；其余 endpoint 均≤5。
- 未确证主条目 13 项，B 文档字段级另列 10 项。
- 代码引用的“文件:行”取自原始扩展路径；压缩文件粒度粗，正文同时给固定字符串，`rg -F` 可回源。

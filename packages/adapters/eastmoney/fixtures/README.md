# 东财夹具来源

均为 #1 已入库的脱敏响应正文，不从网络临时抓取。原始记录在仓库根目录 `docs/design/contracts/samples/`。

| 夹具 | 来源 |
| --- | --- |
| `ulist-two.json` | `samples/intraday-2026-12-01/eastmoney-quote.json` 的 `body` 原文（1.600000、0.300750 两只） |
| `ulist-81.json` | `samples/intraday-2026-12-01/eastmoney-81-valid.json` 的 `body` 原文（请求 81 项、返回 81 项） |
| `ulist-partial-68-of-81.json` | `samples/intraday-2026-12-01/eastmoney-81.json` 的 `body` 原文：请求 600000–600080 共 81 个 secid，只返回 68 项，其中 10 项价格为 0；用 13 项缺项与 10 项零价共同验证逐股失败 |

以下三份没有原始抓包，按 `samples/eastmoney_ulist.json` 记录的 envelope 形状（`rc/rt/svr/lt/full/dlmkts/dsc/data`）与字段字典 B 人工构造，用于覆盖失败分支：

| 夹具 | 用途 |
| --- | --- |
| `ulist-empty.json` | 成功 envelope 但 `data: null`（同一份原始样本里记录的 83 字节空结果） |
| `ulist-bad-fields.json` | `f2` 为 null、`f2` 为非数字字符串、`f3` 与 `f124` 缺失 |
| `ulist-rc-nonzero.json` | HTTP 200 但业务码 `rc != 0` |

## 日 K

`kline-synthetic.json` 和 `kline-invalid.json` 都是离线夹具，不是临时联网抓取。响应 envelope 与 K 线字段顺序依据 `docs/design/contracts/A-行情接口契约.md`；`kline-synthetic.json` 中 2026-07-07 的单行数据摘自 `docs/design/contracts/samples/eastmoney_kline.json` 的 `retry4_shape.first_kline`，其余日期和数值为合成测试值。合成样例含空成交量字段，用于验证 `volumeShares` 不补零。

东财样例未能确证成交量原始单位，适配器不把供应商值映射为股数；日 K 的 `volumeShares` 当前一律为 `null`。

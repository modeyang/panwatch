# D. 提醒引擎实现规格

## 明确结论：不是 UI 占位

目前可确证**核心价格/涨跌幅/涨跌停提醒在background里真实计算、读取报价、调用系统通知、冷却去重及写历史**；设置测试按钮也确实调用通知。置信度来自 runnable源码逻辑，而非仅React表单：`assets/BYHq6VLM.js` 有 condition evaluator/evaluate/canFire/commitEvents; `background/background.js:14` 有每次报价更新触发 `J()`、`chrome.notifications.create` 与 timer。运行时抓包未捕捉到登录提醒或真实用户设定的行情提醒（它不负责股票rule数据语义），通知是否在目标系统展示受许可/OS限制。规则管理页中的**持仓盈亏、百分比目标进度可视化、今日/历史分组/编辑等页面功能不是新的服务器端提醒能力**，其中“最近触发历史”依赖真实持久化历史，不是纯假数据；测试通知不计入规则触发历史。

## 持久化规则结构

配置根字段在 `setting-cache` 中保存（见 E）；alert engine 从 `config.alerts[]` 读 rule，从 `config.alertsSetting` 读全局开关/声音（`background/background.js:14` 投影 config时包含这两字段；`assets/BwPtUlGd.js:1` `r.config.alerts||[]`）。可直接实现的逻辑模型：

```ts
type AlertType = "price" | "percent" | "limit";
type Operator = "gte" | "lte";
type Direction = "up" | "down" | "both";
interface AlertRule {
  id: string;            // rule identity; required for notificationId
  codeId: string;        // Eastmoney secid/内部统一codeId
  code?: string; name?: string;
  type: AlertType;
  operator: Operator;   // >= or <=; price/percent types
  value: number;        // price=币种价格，percent=百分数数值
  direction?: Direction;// 只用于 limit；缺省 up
  enabled: boolean;
  // 可能存在于保存条目内、但本段 evaluator不需要的展示字段另存，不臆造核心参数
}
interface AlertsSetting { enabled: boolean; sound: boolean; }
```

以上声明了 evaluator 实际访问的字段。id/codeId/type/value/operator为价格和百分比比较所需；`limit`忽略operator/value，比较当日`f3`涨跌幅与±9.7%，`direction`选择上/下/任一方向。真实源码有 `case"price"`、`case"percent"`、`case"limit"`，价格字段必须正数且有限；缺价格/涨跌幅、无rule codeId时不触发（`assets/BYHq6VLM.js` 固定串 `function pe(e,t)`、`function M(e,t)`）。具体表单如何初始化/是否某些字段自动派生不全归 evaluator，精确默认值**未确证**；重写数据层禁止默认猜测超过代码证据的字段。

## 触发比较表

| type | 比较数据 | 触发条件 | 构建通知文本 |
|---|---|---|---|
| `price` | `Number(quote.f2)`当前价 `>0` | `operator==="gte"`且现价≥value；否则 `<=value` | “现价 N 元，达到≥/≤ N 元”，同时带 price及可能percent |
| `percent` | `Number(quote.f3)`，必须非空/有限 | `gte`涨幅≥阈值或`lte`涨幅≤阈值。字段为百分数值，比如3.5代表+3.5% | “涨跌幅+N.NN%，达到 …” |
| `limit` | `Number(quote.f3)` | `>=9.7`涨停，`<=-9.7`跌停；`direction` up/down/both 过滤 | “已触涨停/跌停(+/-N.NN%)” |

`9.7`是规则代码常量；不是交易所法定涨停价算法——不同股票板块、ST、北交所/海外标的涨跌幅限制可能不同，**直接照搬会误报/漏报**。实现时若目标是精确复刻，应按代码当前9.7阈值作为兼容；若需求是正确中国证券规则须另行产品决策，不要把这次规格里的固定数变成隐含假设。

## 交易时段约束

- evaluator先对 `m(new Date(now))` 作拒绝，只有通过市场时段函数才能评估；默认美股/港股/沪深的开闭市区间在共享库 `assets/BYHq6VLM.js` 前部，A股时段配置包括上午9:15到11:30、13:00到15:00；单纯周一至周五不够。目标证券代码市场映射取`codeId`前缀。
- 源码在前一手消息中可看到的具体 helper为 `p(e,t)`和`ue(e,t)`：A股时间用Asia/Shanghai，港股用Asia/Hong_Kong，美股用America/New_York，America timezone处理DST；开盘期报价freshness/活跃期刷新策略还有分钟区分。
- 提醒过滤调用的是导入映射 `m`，完整特殊节假日表/精确闭市边界及市值商品市场实现未经过对照行情运行确认；按实际代码有市场休市拒绝，但不能从源码证明交易所节假日库永远准确。复刻时使用 `Asia/Shanghai`/交易日历，不依赖电脑本地timezone。
- UI行情为空/停牌行情时不触发；后台行情 scheduler 根据活跃consumer，在开市期更快刷新，静态调度约1–5分钟 alarm，注册小窗口时约6秒page timer（`background/background.js:14`）。不得将 alarm 期望当作秒级阈值监控。

## 去重、限频、通知id、历史

1. **rule identity / fired key**：`{rule.id}|{rule.type}|{rule.operator}|{rule.value}|{rule.direction||""}`。重复加分隔是源码常量`"|"`与 `R(e)`。同规则设置改变（type/operator/阈值/direction）即新key。读取回老格式`alert_fired_at[rule.id]`时迁移timestamp到新key并删旧条目。
2. **重新触发/冷却**：同规则当日仅可触发一次，比较 `firedAt` 时间按目标市场日历日期（如Asia/Shanghai，不是简单UTC天）。每天换日可再提醒；rule变更会形成新key；旧fired条目在超过259200000ms(3天)后prune。禁用/删除rule会通过releaseRules删除 `id|...` 前缀key；price重新穿越后是否同日二次触发不支持。
3. **重复后台评估**：报价单次更新可触发 evaluate，多tick不产生重复通知，因为firedAt先记；评估产出需通知创建成功才commit。通知失败时release该rule的fired键，以后仍可重试。
4. **Chrome notification id**：`aidingpan_${ruleId||"test"}_${triggeredAt||Date.now()}`。基础类型basic，icon使用icon设置，失败则重试默认logo。权限非granted直接失败；成功后约10秒自动clear；click清通知并打开主窗口。
5. **历史 key / shape**：`alert_history` 最大100条 newest-first；按触发时间先逆序event批次后unshift，保持批次里由前至后的顺序。条目至少 `{ruleId,codeId,code,name,type,direction?,title,message,price,percent,triggeredAt}`；类型rule字段来自rule/报价映射。`alert_history_last_read` 为毫秒时间戳，作为UI未读分隔。`alert_fired_at` 是 `{compositeRuleKey: triggeredAtMs}` map。
6. **跨页/多实例提醒分工**：Chrome中仅background执行evaluation，减少重复；桌面uTools以 `aidingpan_alert_claim__` dbStorage做30秒短期claim；若host无该claim能力则各context可本地通知，所以多实例无原子存储时有重复通知风险（`assets/DaJ5x5zG.js:2`固定串 `aidingpan_alert_claim__`）。VS Code/桌面有不同通知handler；不是每种host都走Chrome notifications。

静态证据：`assets/BYHq6VLM.js:1` 固定串 `var b="|"`、`var ye=9.7`、`alert_fired_at`、`r.length>100`、`Ae=2592e5`；`background/background.js:14` 固定串 `aidingpan_${e.ruleId`、`setTimeout(...,Or)`、`chrome.notifications.create`；UI `assets/BwPtUlGd.js:1` 固定串 `alert-history`、`type:"price"`、`r.config.alerts`。背景变更调 `J()`并 await成功通知后才 `commitEvents`。

## 空值 / 失败降级

- 行情字段无效/缺f2、不为正数：跳过价格；`f3`为空跳过percent/limit，不将null转换0。
- alert总开关`alertsSetting.enabled===false`或rule.enabled!==true、缺codeId：全局/该条跳过。
- alarm刷新/行情源异常：保留最后一份报价；失败tick不清零 f2/f3、不制造规则匹配；等待下次alarm/poll。
- 通知权限被禁/Chrome API缺失/创建失败：后台不提交history，释放失败rule的冷却key供后续重试；fallback logo只在图标失败且前一次失败时使用，不会绕开系统通知权限。
- UI历史读取失败给空数组，不影响背景触发；历史写和cooldown写并行、捕获存储异常（极端时可能发生通知已见但记录/去重没落盘，worker重启后有重复通知风险）。
- `testNotification`只测试toast/系统通知路径，不证明证券数据、阈值/冷却实现。

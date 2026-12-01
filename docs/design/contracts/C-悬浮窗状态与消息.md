# C. 悬浮窗状态机与消息协议

范围：核心页面悬浮窗（content.js ↔ MV3 service worker）；另列 popup/独立窗口复用的共享控制消息。文件固定字符串为压缩文件的检索锚点；下述消息 `type` 按核心闭环及本次抓包实际覆盖整理，不把框架内部组件事件算作协议。

## 三端划分

- **content.js**：所有URL注入的页面端悬浮窗，维护位置/透明度/饱和度/分组/排序、面板展开、可见性、DOM 注入和单页报价快照。源码 `content.js:1`（固定字符串 `aidingpan_widget_pos`、`function O(e)`、`function De()`、`function h()`、`function u(`）。
- **background.js service worker**：唯一报价汇聚者和提醒引擎。读取配置、挑 secids、控制 Chrome alarm/定时器、向启用悬浮窗 tabs 推送报价。`background/background.js:14`（固定字符串 `c.runtime.onMessage.addListener(function(e,t,r)`、`type:"getWidgetData"`）。
- **popup/扩展页面**：`background/index.js` 是全功能页；主弹窗的行情快照只读/写 `chrome.storage.session`。`assets/DaJ5x5zG.js` 是悬浮/提醒共享请求工具。内容端与 popup 并非同一 DOM/React 根，但共享配置及 service worker 最新报价。

## 消息契约（核心范围）

Chrome Runtime messages 都是 JSON可克隆普通对象。若未注明回包，service worker handler 不响应请求者；`sendMessage` callback 仍可能收到 `undefined`。消息字段名区分大小写。

| 类型 | 方向 | payload / 回包 | 触发、去重与状态副作用 | 固定字符串定位 |
|---|---|---|---|---|
| `content-ready` | content → worker | `{type,version:string,visible:boolean,mounted:boolean,activeGroup:number}`；无结构化回包 | content可见且enabled时通知注册tab和当前组，worker记录最近活跃。若内容版本不符/页面DOM不存在会尝试重注入；打开/首次就绪可要求刷新一轮。无普通短间隔节流。 | `content.js` `type:"content-ready"`；`background/background.js:14` `type==="content-ready"` |
| `widget-visibility` | content → worker | `{type,visible:boolean,activeGroup:number}` | `visibilitychange`通知隐藏/显示；worker清理/新增活跃widget。连续页面状态事件自然可能重复，没有协议层seq id。活跃tab登记TTL 30秒；隐藏仍属于最近tab但非可见tab。 | `content.js` `type:"widget-visibility"`；`background/background.js:14` |
| `getWidgetData` | content → worker；极简窗口也用 | content：`{type,force:boolean,visible:boolean,activeGroup:number}`；极简：可另带 `{isSuspend:boolean,suspendInstanceId:string,refreshRate:number,secids:string[]}`。回包 `{type:"widgetData",payload:{config?,quotes:{[secid]:{f2,f3,f12,f13,f14,f124}},updatedAt:number,configRevision:number}}`。 | content首次初始化先读local偏好，随后请求worker；开面板/刷新/延迟轮询时请求。默认非force，force由显式刷新传true。worker按消费者新鲜度合并去重；同一请求在途 Promise 共享。悬浮轮询约10秒（`content.js` 固定 `function f(l=1e4)`），后台报价消费最短4秒，常态freshness约6秒起；hidden不轮询。极简refreshRate默认6秒，worker clamps 至少4秒。content callback等待10秒超时返null。 | `content.js` `type:"getWidgetData"`；`background/background.js:14`；`assets/DaJ5x5zG.js:1` `type:"getWidgetData"` |
| `widgetData` | worker → content tabs | `{type,payload}`，payload同上；worker内部 `tabs.sendMessage` | 报价/配置更新后广播；只对已识别消费者/注册活跃tab。异常 `Receiving end does not exist`/`Could not establish connection`时30秒内对同tab不重复重注入。config变化且页面首次接入会立即完整推送。 | `background/background.js:14` `type:"widgetData"`；`content.js` `o.type==="widgetData"` |
| `widgetGroupChange` | content → worker | `{type,groupIndex:integer>=0}`；无业务回包 | 用户切换组时先写local storage，再发消息。worker设置active group索引并刷新此组所需ticker（后台异步）。客户端无重复切组去重；相同行情请求会按secid集合合并。非法负数忽略。 | `content.js` `type:"widgetGroupChange"`；`background/background.js:14` |
| `setWidgetEnabled` | content → worker | `{type,enabled:boolean}`；回复 `{ok:true}` | 设置弹窗启/停时同步；worker写配置，发config数据和`widgetStateChanged`广播。关掉时content停止轮询/避免重复建DOM。 | `content.js` `type:"setWidgetEnabled"`；`background/background.js:14` |
| `widgetStateChanged` | worker → 全扩展页面 | `{type,widgetEnabled:boolean}` | 配置切换后通知全功能页回写 `pageSetting.widget`。不是报价消息。 | `background/background.js:14` `type:"widgetStateChanged"`；`background/index.js:2` `type!=="widgetStateChanged"` |
| `widget-alive` | worker → content tab探测 | `{type}`；仅成功 callback表示有listener | 注入恢复逻辑探测 content listener；最多每 tab 每30秒重复修复一次。 | `background/background.js:14` `type:"widget-alive"` |
| `configUpdate` | worker → extension views | `{type,payload:{config}}` | 配置变更后广播；配置revision递增。worker对相关报价更新比较config revision和数据时间，合并同tick更新。 | `background/background.js:14` `type:"configUpdate"` |
| `openMainWindow` | popup/content → worker | `{type}`；无结构化回包 | 独立窗口按钮点击；已存在窗口就focus，否则新建popup window。 | `background/index.js:2` `type:"openMainWindow"`；`content.js` |
| `openSuspendWindow` | popup → worker | `{type}` | 极简窗口按钮/右键菜单点击；追踪实例最多3个，已有则复用/聚焦。 | `background/index.js:2`；`background/background.js:14` |
| `quotesUpdate` | 桌面端共享层 → worker | `{type,quotes,updatedAt}`；quotes按quote map传入 | 非Chrome桌面适配，不属于一般popup/content流；worker在场景适用时替换/合并报价，并有6秒左右更新处理节奏。 | `assets/DaJ5x5zG.js:1` `type:"quotesUpdate"` |
| `getWidgetState` | popup/扩展辅助UI → worker | `{type}`；response `{widgetEnabled:boolean}` | 初次读取悬浮组件enabled状态；config读取完成后回包。 | `assets/B4g_h3Tx.js:1` `type:"getWidgetState"`；`background/background.js:14` |
| `testNotification` | 设置页 → worker | `{type,title:string,message:string,sound:boolean}`；response `{ok:boolean}` | UI显式“测试通知”；走与行情提醒相同通知适配，不执行价格规则，不写提醒历史。 | `assets/DaJ5x5zG.js:1`；`background/background.js:14` |
| `clearAllData` | popup设置页 → worker | `{type}`；response `{ok:true}` | 用户在“清理全部数据”确认UI中发；worker先关widget、取消/清通知、重置runtime config与计时器，再清存储/广播新状态。**会删用户配置及行情缓存，应由新实现保留用户明确确认流程**。 | `assets/B7EkkvbY.js:7` `type:"clearAllData"`；`background/background.js:14` |
| 无 `type` 的配置更新对象 | 扩展页面 → worker | `{pageSetting?... , collect?... , active?... , ...config}`；没有独立reply | shared settings store广播/消息fallback。worker仅在对象至少含`pageSetting`/`collect`/`active`之一时接纳，执行`Oe`投影并验证`configUpdatedAt`单调上升，diff后发 `configUpdate`。这是兼容入口，不能误解成类型化任意对象可更新。 | `background/background.js:14` 固定串 `if(!e?.pageSetting&&!e?.collect&&!e?.active)return`；`assets/WedopEtv.js:2`固定串`setStorage`、`storageChanged` |
**限制：**`background/index.js` 其余页面交互还会用组件级或storage service消息；这不是悬浮窗协议，本表明确只覆盖悬浮窗状态/行情/通知闭环。无扩展运行期完整message协议跟踪；上表来自静态listener和固定字符串调用回源。未在运行抓包中模拟hover面板全部按钮，原运行报告也记载 hover面板交互未取证（`item-38-runtime/report.md`）。

## 状态机 / 数据流

```text
未注入
  └─ document_idle → 读取local位置/外观偏好 → content-ready
       ├─ worker说disabled → 等待，不建可见窗
       └─ enabled → 创建悬浮球，加载config+报价 → 折叠态 BALL
            ├─ 点击/hover → PANEL_OPEN（读当前quotes；hover/click只有展示态，不单独拉另一个行情服务）
            │    ├─ 指数区 / 分组列表 → 切换 group index
            │    │     ├─ 持久写 aidingpan_widget_group
            │    │     ├─ widgetGroupChange(index) → worker将该组secids纳入刷新
            │    │     └─ 收到 widgetData → 更新报价、刷新展开列表
            │    ├─ 点个股 → 主窗口 openMainWindow
            │    ├─ 点设置 → 外观/分组/排序设置
            │    └─ 鼠标移出 / Escape / 点击外部 → BALL
            ├─ 手动刷新 → getWidgetData(force=true) → worker数据源刷新 → widgetData
            ├─ 页面隐藏 → 清定时器、widget-visibility(false)
            ├─ 页面显示 → widget-visibility(true), content-ready → 恢复报价timer
            └─ 关闭小组件/页面卸载 → dispose listener/timer；关闭按钮按设置停用/关闭页面
```

### 悬浮窗本地展示状态与数据状态

`panelOpen` / `hoverOpen` 是两个独立boolean，而不是互斥枚举；可能同时为true。数据模型还有 `quotes`、`prevQuotes`、`updatedAt`、`updatedAtTs`、`configRevision`、`activeGroup`、`sortPct`、`opacity`、`saturate`、`dirty`（`content.js` 固定串 `panelOpen:!1,hoverOpen:!1,activeGroup:0`）。球态与面板态由UI事件修改，worker无“open panel”message，只有可见性/数据取回消息。悬浮窗不可见/关闭页不触发ticker刷新；报价共享来自后台按可视消费者集合裁剪。

### 可直接重写的内容端请求节奏

- 每次发送请求最多等待10秒；失败/null时不把null改成空报价。
- 初次mount与配置信息就绪时发 `content-ready` 和 `getWidgetData`；面板展开只读取最近数据，数据轮询约10秒，显式用户refresh走force=true。
- hidden停止轮询；visible恢复时立即读一次后再约10秒循环。可见、enabled、mounted三个条件均满足才执行展示/轮询。
- 报价更新只使用字段 `f2/f3/f12/f13/f14/f124`，保留updateAt/revision可避免旧worker广播覆盖较新报价。

# E. 存储 schema（只列源码能看见的 key）

Chrome MV3 storage 是对象值，不是`localStorage`原始字串；扩展共用层有序列化及迁移适配。仓库未运行扩展，也未读取用户Profile的扩展存储数据；本表无任何个人值、token或cookie。静态key枚举集中在 `assets/WedopEtv.js:2`（固定串 `var Na="setting-cache"` 与 `qc=[Na,...]`），窗口端由 `background/index.js:2`（固定串 `Vt="aidingpan_popup_quote_snapshot"`）及session window id常量可检索。Content脚本固定字符串见 `content.js:1`。发现额外 key 但未能确认持久化具体调用时，会明说而不冒充事实。

## chrome.storage.local / sync / session

| key | 类型 / 可证默认值 | 主要写入者 / 读取者 | 迁移、刷新或清理 | 容量和风险 |
|---|---|---|---|---|
| `setting-cache` | object配置。关键叶：`stockGroup[]`、`stockGroupPosition[]`、`topMarketCodes[]`、`alerts[]`（无规则时UI按[]）、`alertsSetting:{enabled:true,sound:true}`、`pageSetting.widget`默认false、`theme` light。UI大量其余字段默认见源码内置config `ja`，不能单靠空配置补齐。 | `assets/WedopEtv.js`共享storage adapter做主读写；background读取config/收storage变化。全功能页改settings后广播新值，content不改这个key。 | background先local.get key，无值才sync.get同key，命中后把原值复制到local；后续只监听storage.local。应用读取JSON化旧字符串。页面写时config version/revision可防旧更新覆盖。清除数据将local、sync、session和local/sessionStorage分别清理。 | 高容量主文档；股票组/关注列表/规则累积时接近Chrome sync额度；sync迁移仅限旧兼容，不应同步整个大型state。设置对象写入可能超过local单项上限，需小心交易备注等大内容。 |
| `suspend_cache` | object：极简浮窗group/setting状态。静态初值group `show:false,index:0,type:"optional"`；setting含opacity/colorNum/show/refreshRate=6等。 | `assets/WedopEtv.js`共享store；`background/suspend.js`窗口读取 | key在跨页面共享store的local fallback处理；无可见迁移版本标志。 | 低体量，但不要把瞬时窗口refresh时间写入规则对象。 |
| `alert_history` | array，空缺读作`[]`；每条 D 列举的rule事件 | 背景规则引擎写；设置页读、清空。最大100条，newest-first。 | 未发现schema version；重写时需要允许历史老条缺optional字段。clear history写`[]`。 | 最多100项，可限制大小；message长内容可能放大，但常规市场数据小。 |
| `alert_fired_at` | object `Record<string,number>`；缺省`{}` | background rule engine读取、保存；key复合形式`id|type|operator|value|direction`，值Unix毫秒；历史id格式兼容迁移。 | 配置删除/规则更新会释放id旧前缀；过3天prune。 | 小对象。损坏value需验证有限非负时间，保留规则数据而非整对象清空。 |
| `alert_history_last_read` | number毫秒时间戳，缺省按0处理 | 设置/通知历史视图读，用户打开history后写Date.now() | 不随历史写入自动变更；清历史后清未读状态 | 数字，无显著容量风险。 |
| `badge_options` | object；无已证实全局默认值 | background badge配置/适配读取 | 代码有清理路径，无key专属schema迁移证据 | 低风险。 |
| `badge_snapshot` | object `{day:string,key:string,text:string,color:string,title?:string,at:number}` | background更新badge和防止同内容重复设置 | 当日期/选中证券/positionTab变化时校验，不合当天丢弃/重算 | 小对象。 |
| `last_update_check_at` | number毫秒 | background记录上次扩展更新检查 | 距上次约6小时内不主动查 | 小对象。 |
| `promo_config_cache` | object；内部字段/默认值未确证 | shared cache读写 | 未发现明确TTL/迁移契约 | 低概率体积增长，若不可控应加大小限制；字段不能当投资业务配置。 |
| `push2_host_health` | object（host健康选择信息）；内部具体shape未完整确证 |行情数据请求层更新，选host时读取 | 健康源按源码维护/修复，清理Data时清除此key | 小；仅网络元数据。 |
| `push2_list_host_health` | 同上，ulist/clist列表host专用 |行情层 | 同上 | 小。 |
| `push2_chart_host_health` | 同上，K线/图表host |行情层 | 同上 | 小。 |
| `eastmoney_host_fail` | object；host失败时间/计数detail未完全确认 |行情fetch层 | 容错状态 | 小。 |
| `eastmoney_verify_state` | object `{day,count,lastShownAt,mutedDay}`；默认day/count等0 |行情验证码/网页“核验提示”节流逻辑 | 按日期重置count，同日可静音；额度到达5后显示入口；15秒级show throttle | 小。 |
| `eastmoney_kline_direct_failed_at` | number毫秒 | K线direct失败记录；失败降级后读/写 | 10秒左右短期抑制重试；值可过期 | 小。 |
| `lhb_seat_follow` | object/array持仓跟踪形态未完全证实 | 龙虎榜席位Follow功能 | Data清理枚举命中 | 低；容量随着跟踪项增长需设界限。 |
| `recent_stock_searches` | array字符串或记录（具体项结构依consumer） | 搜索输入组件/主页面 | shared Data clear清理；更新失败key也独立记录 | 建议长度有界；结构**未确证**。 |
| `stock_search_primary_failed_at` | number毫秒 | 股票搜索primary源失败时，触发fallback | 以时间节流，有固定生命周期**未确证** | 小。 |
| `cache:rzrq-daily`（以及匹配`cache:*`） | object或列表；缓存值，schema以具体接口决定 | 各本地市场数据模块 | key前缀`cache:`被指定为localStorage类别；存在按数据刷新/失效逻辑；清data枚举不会以固定键逐个删除所有通配 | 风险随payload增长；行情缓存必须有TTL、最大条目数和单项字节上限。 |
| `klineCache` | object/缓存数据；入local的特殊cache key，不属于普通同步配置 | K线缓存读写 | Data清理明确清理；另有市场缓存前缀规则 | 需限制symbol×period×复权×range组合的项数，否则额度会膨胀。 |
| `authSession` | object，包含token/expires/openid等字段 | 登录共享服务读写；认证UI | Data clear enumerates；提供旧字段兼容 | 敏感个人凭据；只能local、不宜sync、不进日志/样本；到期需失效。 |
| `token` / `tokenExpiresAt` / `userInfo` | 分别为string/number/object；登录模块还有兼容字段读取 `accessToken`/`userToken`（它们是对象字段，不是独立key） | 登录UI/共享登录层写，账号状态读 | 登录成功写入；过期/退出/“清除全部数据”删除或覆盖；兼容旧`userInfo.openid`。具体过期动作在fetch侧 **未逐支验证**。 | 同authSession，属凭据类；不写日志、不导出、不跨设备sync。 |
| `webuid` | string ID（生命周期/默认随机生成逻辑有但ID值不输出） | 登录请求/设备标识模块 | Data clear enumerates；可能保持设备注册标识 | 低字节，属稳定标识应限制发送范围；不进debug日志。 |
| `aidingpan_window_main_id` | session中的正整数Chrome windowId；默认null/无值 | `background/index.js` window manager | window被关闭/找不到时恢复查询，session便于browser会话生命周期；单例 | 单个数字。 |
| `aidingpan_window_suspend_ids` | session整数ID数组，最多追踪3个窗口 | background极简窗口manager | 查询/核对后回写清理现存ID；最多3个 | 很小。 |
| `aidingpan_window_suspend_id` | session中单个旧版ID兼容key，默认无值 | background manager migration | 读取老key并合并新数组；详细删除旧key时机需复核 | 小。 |
| `aidingpan_popup_quote_snapshot` | `chrome.storage.session`对象 `{v:1,at:number,updatedAt:number,quotes:Record<secid,quote>}`；quote字段视数据而定，最多120项 | 全功能首页自己的popup页面写入，用于重新打开时快照；同一窗口/会话读 | version必须1；at年龄上限一天；session随着session而非永久保留；writer限120条 | 120股有限上界，TTL一天；报价可能陈旧，读后必须比at确认，不得等同实时。 |

### storage area行为边界

1. **local为主**：主通用store在Chrome首先读取 `chrome.storage.local`；缺失才探 `sync` 并把sync value复制到local。没有发现大多数写入同时落sync，不能把sync说成实时跨设备配置总线。
2. **content local key语义**：`content.js`里`He/Ke/C`可传storage area参数；调用都用`"local"`，未见写`sync`；visibility state存当前tab运行内存，不入storage。
3. **session**：Chrome session仅窗口索引和popup quote snapshot使用；登录、alert历史在共享local API。
4. **storage.local底层值兼容**：background local.set `setting-cache`特定路径存JSON.stringify(config)，read遇旧字符串 JSON.parse；否则沿用storage object值。跨层字段格式迁移不要双重stringify。
5. **容量策略**：Chrome local通常是扩展配额级KB-MB的浏览器服务，不应假设无限；sync限制更严。行情值和Kline要使用TTL、最大key数量、尺寸上限；告警历史100条及popup120只已明确限界。storage quota的准确当前版本运行值未测，不报定值。

## localStorage / 页面镜像 key

| key | 默认/类型 | 写入者 | 作用及迁移 |
|---|---|---|---|
| `aidingpan.boot.theme` | theme字串，默认入口未读到就使用light | `background/index.js` 主页面写；`boot-theme.js:10` 启动时读 | 首帧主题，存储镜像；不是Chrome storage config主源，完整清除时`localStorage.clear()`。 |
| `alert_setting_ui_prefs` | object `{tab:"rules"|"history",groupedView:boolean}`，默认tab rules/view按组件缺省 | alert UI经shared store写；写入debounce200ms | 页面偏好正式store，desktop也可用 dbStorage backend；不用存rule。 |
| `alert_setting_ui_prefs_mirror` | 同shape JSON字串，缺省无 | alert UI直写/读本地存储作为启动早期镜像 | 镜像优先用于初次恢复，然后和`alert_setting_ui_prefs`主值对齐。解析失败忽略镜像，从正式key读。 |
| `__aidingpan_storage_sync__` | JSON字串 `{key,timestamp}` | shared storage adapter在无BroadcastChannel时作为localStorage storage-event跨页通知 | fallback invalidation信号；主传输首选`BroadcastChannel("aidingpan-storage-sync")`，不保存业务数据。 |
| spark调试localStorage策略key（实际字符串由压缩源码常量`Ea`决定，本次未恢复具体内容） | 字符串plan；默认`auto` | `assets/B4g_h3Tx.js` 调试模块读写 | 生产版`DEV:false`会忽略/不写，无主业务配置作用。键名和UI debug开关完整schema **未确证**，不纳入需要复刻的主schema。 |

**未发现 `chrome.storage.sync.set` 的普通配置持续写路径。**`chrome.storage.sync.get`在后台主配置的fallback代码已明确。精确Firefox/桌面dbStorage迁移策略是另一套存储实现，不在本schema里作为MV3要求。

# RA3 Agent V1.0 开发交接

目标是让第三方开发者只依赖公开 TypeScript SDK 编写 AI 玩家，在 Electron 中创建项目、调试和运行实时对战，也可使用 SDK 命令行工具独立模拟和复盘。以外部示例 `framework/examples/allied-baseline` 在 Windows Steam TUC 1.12 盟军单机遭遇战的表现检验框架。

## 当前交接

| 项目 | 内容 |
| --- | --- |
| 最新内测版 | 2026-12-31 [v0.1.3](https://github.com/costanzo/ra3-agent/releases/tag/v0.1.3) 已在 GitHub 预发布，标签指向 `c6690c2`。桌面版使用 Bot API v2，旧项目见[升级与回退](developer.md#升级与回退)。[PUB05 验证](verification.md#pub05) · [发布说明](v0.1.3.md) · [版本清单](v0.1.3.json)。下次实机前完全退出游戏、旧版和启动器，用本包按 [SSE04](plan.md#events)、[LAUNCH02](plan.md#launcher) 和 [UI02](plan.md#battle-ui) 复核 CPU、声音、发令、录制与切局。保留下列实机任务的恢复位置。 |
| 启动器 CPU | 2026-12-31 [LAUNCH03](verification.md#launch03) 复用已核验的只读进程句柄和主模块基址，合并单轮读取，维持 10 Hz 战况采集。Windows 预览包 `artifacts/launcher-cpu-01/windows/RA3-Agent.zip` 包含 UI41。已做实机只读采集对照和独立端口演示。完全退出游戏和旧版后换包，随 [SSE04](plan.md#events)、[LAUNCH02](plan.md#launcher) 和 [UI02](plan.md#battle-ui) 复测整组 CPU、声音、发令、重启与切局，保留 HOST02、GROUP02 等任务。 |
| 二维战术地图 | 2026-12-31 [UI41](verification.md#ui41) 将指挥中心和复盘改为 Canvas 2D 俯视图，移除 Three.js。Windows 预览包 `artifacts/ui41/preview/RA3-Agent.zip` 已通过隔离演示。切换前完全退出旧版和游戏。下一步随 [UI02](plan.md#battle-ui)、[SSE04](plan.md#events) 和 [GROUP02](plan.md#groups) 在 Windows 单机核对原版底图方向、定位、编组、低血量提示及同等规模下的分进程 CPU。保留 UI40、CAT05、UNIT05、HOST02 和 I18N06 的实机任务。 |
| 地图低血量提醒 | 2026-12-31 [UI40](verification.md#ui40) 已接入指挥中心和战局复盘。隔离演示和 11 局历史快照对照通过。下一步随 [UI02](plan.md#battle-ui) 在 Windows 单机核对密集交战、盟友、维修回血和敌军撤出视野，再对照同局复盘。保留 CAT05、UNIT05、HOST02、SSE04 和 I18N06 的原任务。 |
| 游戏数据目录 | 2026-12-31 [CAT07](verification.md#cat07) 已按领域拆分[游戏数据](../../game-data/README.md)。从[清单](../../game-data/manifest.json)查找对象定义、中英文词表和版本派发参数。公开数据包与拆分前逐字节一致，旧录制 200 帧复算一致。下一步 [CAT05](plan.md#catalog) 随 UNIT05、UI02 核对实战生产与技能。保留 HOST02、SSE04 和 I18N06 的原有任务。 |
| SDK 离线工具 | 2026-12-31 [HOST09](verification.md#host09) 合并 Runner 和 SDK。`ra3-bot` 仅支持离线测试，实时机器人由 Electron 运行。旧项目见[升级指南](developer.md)。以下条目中的独立实时 Runner 均为历史行为。下一步 [HOST02](plan.md#hosts) 随 UI02、SSE04，在获授权的单机对局用桌面端验证观察、指挥、录制及切局，再用 SDK 复算。保留 CAT05、UNIT05、I18N06 等原有任务。 |
| 实时事件流 | 2026-12-31 [SSE01–03](verification.md#events) 完成 Launcher [SSE 增量推送](../../apps/README.md#订阅实时战况)、Electron 与 Runner 订阅和桌面分批刷新。Windows 测试包 `artifacts/sse-01/windows/RA3-Agent.zip` 已通过解压演示。下一步 [SSE04](plan.md#events) 随 CAT05、UNIT05 和 UI02 用同包组件在单机对照不同负载下的 CPU、指挥、断线、切局和回放。保留 I18N06 等原实机任务。 |
| 运行时游戏目录 | 2026-12-31 [CAT01–04](verification.md#catalog) 已通过加载、关系查询、旧脚本、归档复算和隔离演示。见[架构](../../ARCHITECTURE.md#游戏目录和脚本边界)、[SDK 查询](../../framework/sdk/README.md#游戏目录和逐帧能力)及[归档方法](../../framework/sdk/README.md#catalog-replay)。下一步 [CAT05](plan.md#catalog) 随 UNIT05、UI02 用配套构建复核实战生产与技能，再重算新录制。保留 I18N06 等原有任务。 |
| 桌面单实例 | 2026-12-31 [HOST08](verification.md#host08) 已通过 Windows 开发版与解压版并发启动、最小化唤醒、异常重启和隔离演示。预览包 `artifacts/host08/final/RA3-Agent.zip`。先退出旧版。下次 [UI02](plan.md#battle-ui) 在真实一体化对战时最小化再双击，复核游戏和工作台一起恢复，指挥与录制连续。保留 HOST02、LAUNCH02、I18N06 和 UNIT05 的恢复位置。 |
| Electron 中英文 | 2026-12-31 [I18N01–05](verification.md#desktop-i18n) 完成中英文切换与 Windows 解压包演示。预览包 `artifacts/i18n/windows/RA3-Agent.zip` 包含 HOST08。首次跟随系统，在「设置 → 外观 → 界面语言」切换。新发起的参谋回答跟随界面，历史保留原文。[扩展说明](desktop-i18n.md)。下一步 [I18N06](plan.md#desktop-i18n) 随 UI02 核对游戏窗口和实机录制，随 LLM04、LLM07 核对真实模型。保留 UNIT05 等任务恢复位置。 |
| 单位数据与海军 | 2026-12-29 [UNIT01–04](verification.md#unit-data) 已完成共享目录、姿态观测、伤害估算、海军技能和自动验证。见[原始核对表](../RA3-单位数据对照.xlsx)与 [SDK 示例](../../framework/sdk/README.md#单位资料朝向和潜艇)。下一步 [UNIT05](plan.md#unit-data) 用本次重建的配套组件在 Steam TUC 1.12 单机验证读数、技能、实际掉血与重播。既有 GROUP02、RANGE02、RANGE04 等实机任务独立保留。 |
| 数字编组 | 2026-12-29 [GROUP01](verification.md#groups) 完成[桌面框选](../../apps/README.md#框选编组)和 [SDK 编组](../../framework/sdk/README.md#数字编组与统一下令)。Windows 预览 `artifacts/groups-01/windows/RA3-Agent.zip`。下一步 [GROUP02](plan.md#groups) 完全退出游戏后用同包组件在单机核对一条指令调动两名成员、玩家手选恢复和重播。保留 TACTICS03、TERRAIN02、JOINT03–04、CMD08 与 UI02。 |
| 建造与采矿 | 2026-12-29 [DOCK06](verification.md#dock06) 建造计划统一自动放置，保留玩家接管。旧项目见 [SDK 迁移说明](../../framework/sdk/README.md#地图与自动建造)。[DOCK05](verification.md#dock05) 已移除实时矿车告警，可用[离线采矿审计](../../scripts/audit-harvest.mjs)复查返厂轨迹。 |
| 地图地形 | 2026-12-29 [TERRAIN01](verification.md#terrain01) 已统一使用 `terrain`。SDK 旧脚本见[迁移说明](../../framework/sdk/README.md#查询地形和资源)。下一步 [TERRAIN02](plan.md#terrain) 使用重建后的配套组件，结合 TACTICS03 在单机核对等图、坡道、回防和换局。保留 JOINT03–04 与 CMD08 的原恢复位置。 |
| 路径与编队 | 2026-12-28 [TACTICS01–02](plan.md#tactics) 已接入单位、建筑、SDK 和桌面面板，完成[隔离演示和离线验证](verification.md#tactics)。Windows 预览为 `artifacts/tactics-01/preview/RA3-Agent.zip`。更新前完全退出游戏。下一步 TACTICS03 在 Steam TUC 1.12 单机验证路径点、循环、队形与回放。保留 JOINT03–04 和 CMD08 的恢复位置。 |
| 盟军三路合击 · 无限岛 | 2026-12-31 [JOINT03C v0.3.2](../strategies/allied-joint-offensive.md) 加入守护者近战碾压和指示器切换冷却。见[两局复算、连续帧模拟及上版船坞实录](verification.md#joint03c)。完全退出旧版桌面端和游戏后使用 `artifacts/joint-032/windows/RA3-Agent.zip` 内置版。[JOINT03–04](plan.md#joint) 先复测左侧盟军对简单升阳、初始资金 10000，再换右侧。核对碾压接触与战损、恢复主炮、两矿返矿、越坡、登陆、投弹及舰队参战。保留 TACTICS03、CMD08、ARM01、AIR04 与 GEN06–10 的原进度。 |
| Windows 启动器 | 2026-12-28 [HOST07](verification.md#host07) 已移除八种历史回调的识别和替换逻辑。升级或回退启动器前须完全退出游戏。Windows 测试包 `artifacts/host-07/2d8073c/preview/RA3-Agent.zip` 已通过解压演示。按 [CMD08](plan.md#player-commands) 关闭自动指挥，先在单机遭遇战确认移动、姿态和训练，再验证同版重连、旧回调拒绝和重启后恢复。 |
| 宿主清理 | 2026-12-28 [HOST05](verification.md#host05) 已移除未使用的代码、旧桌面 IPC 和旧版发布分支。桌面通过 `prepare` 启动机器人，命令行保留 `--bot`。历史五件归档的复验方法见[发布流程](release.md)。实机接续 HOST02、LAUNCH02、UI02。 |
| 机器人接口与录制 | 2026-12-28 [HOST06](verification.md#host06) 已切换到 Bot API v2。八个模板、CLI 和桌面端使用同一套动作、项目信息与录制规则。升级前查看[开发指南](developer.md)和[数据目录说明](../../apps/README.md#用户目录)。Windows 实机接续 HOST02、LAUNCH02、UI02。 |
| 对局命令接口 | 2026-12-28 [HOST04](verification.md#host04) 已将发令相关接口归为指挥权、单位、建筑和玩家四类。旧路由已移除，启动器、桌面与 Runner 需配套升级。[HTTP 迁移说明](../../apps/README.md#旧-http-客户端迁移)。独立演示已按 OpenAPI 校验请求及回执，下一步按 [HOST02](plan.md#hosts)、LAUNCH02、UI02 在 Windows 实机对照回执和实际效果。 |
| 机器人执行路径 | 2026-12-28 [HOST03](verification.md#host03) 已移除 Runtime 内置策略。桌面与 Runner 统一加载 SDK 机器人。8 个示例构建产物与清理前一致，清理前录制的 200 帧决策复算一致。下一步按 [HOST02](plan.md#hosts)、UI02 用同一构建在 Windows 实机核对指挥权、停止重启、延迟回执与切局。保留以下发布和实机任务的恢复位置。 |
| v0.1.2 内测版 | 2026-12-27 [v0.1.2](https://github.com/costanzo/ra3-agent/releases/tag/v0.1.2) 已在 GitHub 预发布，标签指向 `f7fcb47`。从本版起[只上传 ZIP 和校验文件](release.md#pub01)。[PUB04 验证](verification.md#pub04) · [发布说明](v0.1.2.md) · [版本清单](v0.1.2.json)。下一步用同包组件按 RANGE02、RANGE04 在 Steam TUC 1.12 单机遭遇战复核星级、切换武器与实际开火距离。保留 UI02、SITE02、GEN10、ARM01 等恢复位置。 |
| 武器与星级 | 2026-12-27 [RANGE03](verification.md#range03) 已按 EA XML 扩展[三阵营武器查询](../../framework/sdk/README.md#三阵营武器查询)，覆盖共享目录全部 84 个单位模板和 51 个建筑模板。原生指定攻击仍限 8 种盟军单位。自动验证和旧录制复算通过。[RANGE02、RANGE04](plan.md#武器与星级) 待 Windows 实机。先核对[守护者、标枪和缩小光线](verification.md#range01)，再对照换炮、变形、驻军和防御塔。保留 SITE02、GEN10、ARM01 等恢复位置。 |
| 官网和单位造价 | 2026-12-27 [SITE02](verification.md#site02) 已核对 [www.ra3agent.com](https://www.ra3agent.com/) 的导航和 [v0.1.1](https://github.com/costanzo/ra3-agent/releases/tag/v0.1.1) 下载入口。[部署说明](../../apps/site/README.md#vercel-部署)。[SITE01](verification.md#site01) 已校验 81 个出厂模板。下一步按[清单](plan.md#官网与生产目录)实测多功能步兵战车 800、突击驱逐舰 1500 的面板价格与实际扣款。保留 GEN10、ARM01 等原生验收位置。 |
| 核心、科技与队列 | 2026-12-27 [GEN09](verification.md#gen09) 已接入十种升阳核心、三阵营海陆基地车、科技前置、生产队列查询及演示队首控制与协议冷却。574 项通过，2 项默认忽略。Windows 预览包和[电厂核心示例](../../framework/sdk/README.md#升阳核心示例)在 `artifacts/platform-03/final/`。下一项 [GEN10](platform.md#gen10-实机验收) 待实机。先在已有升阳建造场的单机遭遇战观察，核对位置、接管、展开、完工与重播。原生队列控制、主动协议和其他研发仍待补。保留 GEN06、GEN08 及以下各项的恢复位置。 |
| 平台新增动作 | 2026-12-27 [GEN07](verification.md#gen07) 已接入阿波罗对空、批量训练、乘员和驻军整组撤出、盟军海上基地车展开与友方伪装。新包及独立防空示例位于 `artifacts/platform-02/final/`。542 项通过，2 项默认忽略，隔离演示通过。下一项 [GEN08](platform.md#gen08-新增能力实机验收) 待实机。先用同包组件观察能力，再核对实际效果、手选保持和重播。以下原有实机恢复位置继续保留。 |
| 通用脚本平台 | 2026-12-27 [GEN01–05](verification.md#platform) 通过编译、合成快照、仓库外公开包和隔离演示验收。[能力矩阵](platform.md)与[独立项目示例](../../framework/sdk/README.md#游戏目录和逐帧能力)。`artifacts/platform-01/final/` 含 Windows 预览包、阿波罗项目和单文件。下一项 [GEN06](plan.md#platform) 待实机，先在单机观察模式核对机场与单位能力，再分阵营验证下单结果、接管与重播。保留以下原任务恢复位置。 |
| 盟军装甲推进 v0.3.0 | 2026-12-27 [ARM01](verification.md#arm01) 已接入独立脚本、对战中心、项目模板和 Windows 预览包 `artifacts/armor-01/preview/RA3-Agent.zip`。[战术与预算](../strategies/allied-armored-push.md)。无限岛双侧 6 组离线模拟、脚本观察与桌面隔离演示通过。下一局使用同包组件，按盟军对升阳、10000 开局启用自动录制。待核对二级许可实际扣款与守护者解锁、指示增伤、防空、撤修回血、海上收尾、胜负与重播同步。保留 AIR04、RUSH 和其他原有恢复位置。 |
| 空地快攻 v0.3.1 | 2026-12-26 [AIR04](verification.md#air04) 修改集结射击、撤退重整、飞机选敌与条件二矿。[战术与复测](../strategies/allied-air-rush.md)。下一局用 `artifacts/air-031/preview/RA3-Agent.zip` 同包实测。核对二矿入账、标枪集火、首队损失、机甲工厂净掉血和自然胜负。 |
| 空地快攻 v0.3.0 | 2026-12-26 [AIR03 版本](verification.md#air03)与[实机反馈](verification.md#air03-native)。8 分 28 秒的 `1de3333e` 已确认先进航空学扣点与选中。单矿对双矿，重整时遗漏反甲射击，机甲工厂可见样本满血，最终我方全灭。保留原包 `artifacts/air-03/preview/RA3-Agent.zip`。 |
| 空地快攻实机 | 2026-12-26 [AIR01 两局](verification.md#air01-native-2)均运行 v0.1.0。中等升阳一局海岸僵持手退、一局败。继续跟踪首波标枪、海上选敌、返航与补员。离线复盘图 `artifacts/air-review-744f-a2d0/index.html`。 |
| 盟军协议选择 | 2026-12-26 [AIR02](verification.md#air02) 已接入 SDK 与双营空地快攻 v0.2.0。保留原包 `artifacts/air-02/preview/RA3-Agent.zip`。AIR03 已从原生对局录制核对「先进航空学」扣点和已选状态，待游戏重播交叉验证。接续下方 AIR01 空袭验收。其他脚本沿用原策略。 |
| 双营空地快攻 | 2026-12-26 [AIR01](verification.md#air01) 已接入独立脚本、桌面内置机器人和项目模板。[战术与预算](../strategies/allied-air-rush.md)。Windows 预览包 `artifacts/air-01/preview/RA3-Agent.zip` 含配套启动器与原双兵营版。离线与隔离演示通过。首轮实机观察和待复测项见上方空地快攻实机记录。保留 RUSH02、RUSH04–09、UI02、REC01–03 及 CMD02–09 恢复位置。 |
| 战场播报 | 2026-12-26 [UI39](verification.md#ui39) 已对齐首行、精简文案并区分「消灭」与「摧毁」。Windows 预览包 `artifacts/ui39/preview/RA3-Agent.zip` 含 REC01–03。两局隔离演示和「无限岛」历史录制验证通过。下一次 UI02 实机在一体化窗口对照建筑被毁、出售和撤离视野的播报，再核对同一局复盘。保留 REC03、REC02、REC01 与 CMD02–09 的恢复位置。 |
| 对战记录迁移 | 2026-12-26 [REC03](verification.md#rec03) 已将列表迁入 `history/matches.json`。Windows 预览包 `artifacts/rec-03/preview/RA3-Agent.zip` 含 REC01 和 REC02。已通过旧版列表迁移、两局隔离演示、删除与重载验证。未启动用户的实际配置。下次使用新版时先退出旧版，核对原有列表和回放入口，再接续 REC02、REC01、UI02 和 CMD02–09。 |
| 对战记录删除 | 2026-12-26 [REC02](verification.md#rec02) 已移除独立清理工具，Windows 预览包 `artifacts/rec-02/preview/RA3-Agent.zip` 含 REC01。桌面端支持单条删除、清空记录和删除匹配项。默认保留文件，勾选回收只处理所删记录独有的录制。隔离验证通过，待用测试片段复核 Windows 原生确认框和回收站。保留 REC01、UI02 与 CMD02–09 验收位置。 |
| 战后录制 | 2026-12-25 [REC01](verification.md#rec01) 预览包 `artifacts/rec-01/preview/RA3-Agent.zip` 含 CMD01 和 UI38。已核对原局在退局当秒归档，旧版把随后播放的游戏重播记成两局。新版在采集时排除游戏重播，历史回放可在压缩期间打开。两局隔离演示已通过，待用配套启动器实测保持机器人开启、播放重播、再开新局。保留以下各项恢复位置。 |
| 原生玩家命令 | 2026-12-25 [CMD01–09](plan.md#player-commands)。[无限岛双兵营实机首局](verification.md#cmd-db6d60c3)由用户确认完整重播，609/609 条已提交操作逐条匹配，434 次移动与攻击均恢复空选择。下次获授权的对局优先复核手选单兵及多选保持，记录原局胜负和关闭 Agent、重启原版游戏后的结算，再用盟军自动对战覆盖电厂、精炼厂与补建。继续批量训练、技能、维护、混合操作及多图验收。保留 [CMD01 预览包](verification.md#cmd01) `artifacts/cmd-01/preview/RA3-Agent.zip`、UI38 包和以下实机恢复位置。 |
| UI38 测试包 | 2026-12-25 [UI38 直接回放与播报对齐](verification.md#ui38) 位于 `artifacts/ui38/preview/RA3-Agent.zip`。包含 [UI37 录制自动压缩](verification.md#ui37)、[UI36 地图悬停提示与对战列表](verification.md#ui36)、[UI35 独立复盘页](verification.md#ui35)、[UI34 战局复盘](verification.md#ui34)、[UI33 开局自动录制](verification.md#ui33)、[UI32 播报图标与颜色](verification.md#ui32)、[UI31 批量测试按需保存](verification.md#ui31)、[UI30 录制、回放与错误日志](verification.md#ui30)、[UI29 精简机器人管理页](verification.md#ui29)、[UI28 开局自动指挥](verification.md#ui28)、[UI27 固定工作台导航](verification.md#ui27)、[UI26 对局内切换参谋模型](verification.md#ui26)、[UI25 战场播报](verification.md#ui25) 和 [UI24 单列对战中心](verification.md#ui24)。下一次 UI02 实机先仅勾选自动录制验证观察首帧，再同时勾选两项，复核连续两局的指挥与录制、局中分段、长局结束后压缩与回放、复盘后返回当前对战、长局地图与多行播报同步、浏览机器人详情时指挥模式保持、手动暂停、关闭参谋后的编组操作、多目标进入视野、[UI22 自动准备对局](verification.md#ui22)、切换模式和 [UI20 手动操作](verification.md#ui20)，继续 UI19、UI18、UI16、HOST02 和 LAUNCH02 的验收。 |
| 目录迁移测试包 | 2026-12-22 [目录迁移后预览包](verification.md#layout01-preview) 基于 `72c49aa`，位于 `artifacts/layout01/preview/RA3-Agent.zip`。解压演示和离线回放通过。下一次 UI02、HOST02、LAUNCH02 用包内配套启动器复核真实对局，保留 UI16 和内测版。 |
| 工程目录 | 2026-12-22 [LAYOUT01](verification.md#layout01) 框架及示例迁入 [framework/](../../framework/)。从仓库根目录运行 `npm --prefix framework ci` 和 `npm --prefix apps/desktop ci`。桌面构建会先构建框架。下一步仍按 UI02、HOST02、LAUNCH02 的原位置恢复。 |
| 一体化对战 | 2026-12-21 [UI16](verification.md#ui16) 修复切换窗口时的零尺寸和重绘问题。预览包 `artifacts/ui16/preview/RA3-Agent.zip` 含 [UI13](verification.md#ui13)、UI14、[UI15](verification.md#ui15) 与 LLM10。按[操作说明](../../apps/README.md#windows-一体化对战)用配套启动器和普通窗口游戏，下一次 UI02 从观察模式验证游戏保持焦点时自动入局的首帧，再复核资源栏、原生输入和恢复。保留 HOST02、LAUNCH02 及现有内测包。 |
| 桌面头像 | 2026-12-21 [UI14](verification.md#ui14) 已收录 Steam 原版 215 张对象头像。帝国 12 种常规建筑、10 种核心及 3 种变形单位已在 Electron 测试场景核对。[重新导入](../../apps/README.md#单位和建筑头像)。下一次 UI02 实机核对展开和切换形态，UI13 继续原验收步骤。现有 v0.1.1 包未更新。 |
| Electron 与 Runner | 2026-12-21 [HOST01](verification.md#host01) 完成 13 项修复和隔离演示。允许多端观察，每局只有一个发令方。Launcher、桌面端和独立 Runner 需要一起更新，现有 v0.1.1 包不含本次改动。下一步按 [HOST02](plan.md#hosts) 结合 LAUNCH02、UI02 复核 Windows 实机。 |
| 启动器源码 | 2026-12-21 [LAUNCH01](verification.md#launch01) 已改为单文件，统一错误响应，修复视野、读图、队列与进程状态。macOS 隔离演示及 Windows 目标检查通过。下列 v0.1.1 包不含本次改动。下一步按 [LAUNCH02](plan.md#launcher) 在 Windows 重新打包并复核托管退出与真实对局，保留 UI02 原验收位置。 |
| v0.1.1 本地包 | 2026-12-20 [PUB03 · v0.1.1 内测版](verification.md#pub03) 位于 `artifacts/releases/v0.1.1/`，可直接运行 `artifacts/portable/v0.1.1/RA3-Agent/RA3-Agent.exe`。包含 `1f56c78` 上的未提交改动，已验解压演示和离线项目。未创建标签或线上 Release。下一步按 UI02 使用本包配套的启动器复核真实对局。[发布说明](v0.1.1.md) · [清单](v0.1.1.json) |
| 镜头定位 | 2026-12-20 [CAM01 双击定位](verification.md#cam01) 在「无限岛」实机验证游戏失焦时跳转、边缘限位、矿点停留和基地恢复。预览包 `artifacts/camera-01/preview/RA3-Agent.zip`。切换版本时需配套更新启动器。下一次 UI02 复核便携版连续双击和已选中部队时的表现，保留 UI03 与 SOUND01 恢复位置 |
| 后台声音 | 2026-12-20 [SOUND01](verification.md#sound01) 桌面启动机器人或启用自动指挥时会按需打开游戏后台声音。独立 Runner 在 `--control` 进入指挥时检查。下次按 UI02 实机切到其他窗口，核对声音持续播放和手动关闭。 |
| 桌面标志 | 2026-12-20 [UI10 R3 字标](verification.md#ui10)。工作台与原型共用 SVG。Windows 开发版和预览包均以带内嵌图标的 `RA3-Agent.exe` 启动。窗口与 EXE 图标已核对，任务管理器列表仍待目视确认。预览包在 `artifacts/ui10/RA3-Agent.zip` |
| 桌面工作台 | 2026-12-20 [UI09 演示设置与退出](verification.md#ui09)。从「设置 → 游戏与启动器」开启演示模式，在对战页底栏结束演示。保留 [UI08 地图名称](verification.md#ui08)、[UI07 桌面迁移](verification.md#ui07)与 [UI04–UI06 Web 原型](../../design/README.md)。下一步沿 UI02、UI03 核对真实对局，LLM07 另验真实模型 |
| 地图编组 | 2026-12-20 [UI11 编号抖动](verification.md#ui11)已在源码修复，五档缩放和隔离演示通过。下次 UI02 实机在小地图和放大地图上观察连续移动时数字与圆框是否同步。 |
| 战场地图 | 2026-12-19 [UI03 敌方建筑记忆](verification.md#ui03)桌面回放和隔离演示通过。独立预览包 `artifacts/map-visibility-01/RA3-Agent.zip` 基于 HOME01，仅更新地图渲染。下一次实机从侦察前启动，核对撤离后空心方框、重见和拆除后的原址清理。保留 UI02 及其他任务恢复位置 |
| 机器人元数据 | 2026-12-20 [META01](verification.md#meta01) 已接入六个模板、Electron 和 Runner。编辑 [bot.json](../../framework/examples/allied-infantry-rush/bot.json) 后在独立项目运行 `npm run bundle`，按[开发者指南](developer.md#命名和分享机器人)导入 `dist/bot.cjs`。独立预览包 `artifacts/meta-01/release/RA3-Agent.zip`。下次实机沿 UI02、RUSH09 核对，保留原验收版本及内测附件 |
| 编程助手 | [SKILL01](verification.md#skill01) 和 [META01](verification.md#meta01) 离线验证通过。[ra3-bot](../../skills/ra3-bot/SKILL.md) 轻量版随新项目分发。新版完整版 `artifacts/meta-01/skill/ra3-bot.zip` 可从零建项。Codex 和 Claude Code 已识别旧版，下一步按[安装说明](developer.md#bot-skill)在目标 DeepSeek Harness 版本核对发现路径。旧版 `artifacts/skill-01/ra3-bot.zip` 保留 |
| 用户目录 | 2026-12-20 [HOME01](verification.md#home01) 已更新。桌面端只读取[当前用户目录](../../apps/README.md#home)下的 `config/`，空目录首次启动时只创建默认配置 `settings.json`。工作台、隔离演示和 [v0.1.1 首次启动](verification.md#pub03)复核通过。其他任务保留原恢复位置 |
| 参谋问答 | 2026-12-21 [LLM10](verification.md#llm10) 修复 [LLM09](verification.md#llm09) 回答随战况变化立即消失。已核对 `artifacts/ui16/preview/RA3-Agent.zip` 包含修复。在「设置 → 战局参谋」确认已启用的模型，进入指挥中心，核对「局势如何」的原文、历史标记与依据。[用法和发送范围](advisor.md)。旧预览包和内测附件未变 |
| 参谋下一步 | [LLM04](plan.md#advisor) 待用已授权的模型端点做真实对照和盲评。[LLM07](verification.md#llm07) 待用户 Windows 实机验证。在「设置 → 战局参谋 → 添加模型」配置模型，在对局中直接切换已保存的模型或关闭。记录版本、时延、证据时效和切局表现，保留 RUSH07、UI02 与内测发布恢复位置 |
| 快攻进度 | 2026-12-19。[双兵营快攻](../../framework/examples/allied-infantry-rush/src/bot.ts)在 [RUSH08 指定攻击](verification.md#rush08)基础上增加 [RUSH09 威胁排序与集火](verification.md#rush09)。快攻 51 项离线通过。新版单文件为 `artifacts/rush-09/allied-infantry-rush.cjs`，RUSH08 预览包仍内置旧版 |
| 桌面入口 | [对战中心](verification.md#ui24)点「管理机器人」查看所选机器人的详情和来源。点「准备对战」仍沿用 [UI01](verification.md#ui01) 的流程，先观察，再启用自动指挥。手动编组指令还需确认，会接管对应单位。[UI02](plan.md#battle-ui) 待下一次获授权的实机对局核对，v0.1.0 附件未变 |
| 快攻下一步 | 用户自行按[运行说明](../../apps/README.md#双兵营快攻)导入 RUSH09 单文件，在无限岛核对混合敌群中的集火、转火、实际开火与目标掉血。继续检查 RUSH04 攻塔、RUSH05 受击反应、RUSH06 清理电站和自然结算、RUSH07 矿车折返时的避让时机、移动确认和战损。记录版本摘要、出生点和升阳指挥官。[RUSH02](plan.md#rush) 初版负，[RUSH03](verification.md#rush03) 射程版 1 胜 0 负，同版十局还差 9 局。恢复时用该版归档，复查移动超时和延迟收盾 |
| 内测基线 | 2026-12-18。**首个内测版本为 [v0.1.0](https://github.com/costanzo/ra3-agent/tree/v0.1.0)**。开发里程碑 V1.0 本地验收 47/47。[修复版双包](verification.md#rc-recovery) `b817bbd` 通过[正式实机 9/9](verification.md#r05-b817bbd)、[R05 双项专项](verification.md#r05-slope)和[发布目录复验](verification.md#pub01) |
| 自动采矿 | 23 座精炼厂全部自动落地。18 座开局矿场各完成至少两轮，5 座补建厂中 3 座观察到返矿和增收，累计返厂 921 次。[Pool Party](r05-b817bbd-pool.md)、[Canals of Carnage](r05-b817bbd-canals.md)、[无限岛](r05-b817bbd-infinity.md)各三局自然结算，盟军九负 |
| 最后两项 | 同一电厂订单三次被拒后，间隔 1092 ms 换址落地并清队列。训练拒绝后另一座训练营实际入队并出兵。两项均在专项 Bot 上验证，394/394 帧回放一致，未计入九局 |
| 发布准备 | [PUB01](release.md#pub01) 和 [PUB02](verification.md#pub02) 完成。仅使用 `artifacts/releases/v0.1.0/` 下的五个附件。见[内测说明](v0.1.0.md)和[版本清单](v0.1.0.json)。Windows 组件未经代码签名，SDK 和 Runner 均为 0.1.0 |
| 发布恢复 | 用户在 GitHub [手动创建内测 Release](release.md#pub02)，选择已有标签 `v0.1.0` 并勾选 Pre-release。发布说明与工具在 main，标签指向实机验收过的 `b817bbd`。本次没有创建 Release 或草稿 |
| 其他复核项 | [长图撤退、姿态重复提议与移动超时](r05-b817bbd-canals.md#commands) · [四人图重复访问空位](r05-b817bbd-pool.md#换址与训练复核) · [原生操作缺口](plan.md#dock) · [旧版九局](verification.md#r03-matrix) |
| 实机恢复 | 历史 R05 专项和本次两局快攻均已结束。`artifacts/rush-03-native-01/events.jsonl` 末条为 `STOPPED`，宿主、Bot、录制、Launcher 和本地监听已停止，保留游戏。新一局由用户确认并手动开局 |
| 验证 | [双矿短测](verification.md#dock02-auto) · [完整局和补建](verification.md#dock03-auto) · [双包摘要及旧录制单帧差异](verification.md#rc-auto) · [接口迁移](../../apps/README.md#指挥和生产接口) |

## 无上下文时如何接手

1. 读根目录 [AGENTS.md](../../AGENTS.md)。在仓库根目录检查 `git status --short --branch` 和 `git log -5 --oneline`，保留已有工作。上表中的基线用于定位历史，无需切换分支或回退。
2. 在[执行清单](plan.md)搜索下一项编号，核对前置任务、源码、测试和[验证记录](verification.md)。如果实现领先于文档，先复核验收条件并补证据，避免重写。
3. 默认按清单顺序推进。每次选择一项可独立验收的任务，在清单标为进行中。缺实机或外部条件时记录具体缺口，继续不依赖它的工作，保留原任务编号。
4. 在同一变更里更新三处。清单勾选任务或写明剩余子步骤，在验证记录追加结果，在上表覆盖当前进度、下一编号和第一步。未完成时留下文件、已通过和仍失败的用例、复现方式及恢复条件。无需依赖聊天记录。
5. 里程碑只有在对应验收行和证据都齐全时才能通过。新增工作使用新编号，保留已有编号。范围或优先级调整需记录日期、原因和受影响的验收项。

## 里程碑

版本号表示官方示例和框架联合验收的节点。当前 npm 包为 `0.1.0`，`Bot.apiVersion` 为 `2`，两者独立于里程碑编号。下表给出验收目标，实际进度只在[执行清单](plan.md)维护。

| 节点 | 验收任务 | 开发者可验证的结果 |
| --- | --- | --- |
| V0.1 基础控制 | [A06](plan.md#actions) | 公开 SDK 可组合警戒、侦察、补员与防守，能解释指令选择，手动接管有效 |
| V0.2 自动开局 | [B06](plan.md#building) | 已展开的盟军建造场能自主完成发电厂、训练营和精炼厂的选址、建造、放置与确认 |
| V0.3 持续运营 | [P05](plan.md#production) | 预算、供电、扩张和持续生产可协同运行，资源不足后能恢复 |
| V0.4 小队协作 | [S05](plan.md#squads) | 可分配、集结、调度和补充多个小队，协调防守、侦察与进攻 |
| V0.5 完整对局 | [S06](plan.md#squads) | 同一外部 Bot 在一张地图从开局运行至自然终局，正确结束并清理状态 |
| V1.0 开发平台 | [R01–R05](plan.md#release) | 第三方开发流程通过，官方示例在多张地图稳定完成对局，版本、文档和验证证据可复查 |

**V1.0 验收口径**。按 [R01 九局矩阵](release.md#九局矩阵)完成三图各连续三局。记录地图、出生位、对手、难度和实际胜负。Bot 自主完成选址、生产和放置，包括精炼厂扩张与补建。胜负均可，每局须有实际运营和对战证据。

首版保证上述盟军场景，其他阵营的观测与现有功能继续回归。全阵营自动运营、在线对战、机器学习、锦标赛平台、建造顺序搜索和局部战斗模拟留作后续扩展。

## 已有实现与边界

| 入口 | 已有能力与后续工作 |
| --- | --- |
| [Launcher](../../apps/launcher/) · [OpenAPI](../../contracts/openapi.yaml) | Rust 采集与本地 HTTP 服务。区分断开、未入局、等待快照、过期和切局。接口变更同步 Rust、契约、Runtime、Electron 和测试 |
| [Runtime](../../framework/runtime/src/core/runtime.ts) · [BotManager](../../framework/runtime/src/bot/manager.ts) | 宿主管理对局、机器人生命周期、手动接管、候选校验、调度和命令反馈。策略与任务由 SDK 机器人实现。 |
| [SDK](../../framework/sdk/README.md) · [外部 Bot 宿主](../../framework/runtime/src/bot/) | 已有 Snapshot、Bot、Behavior、compose、地图与资源查询、自动建造和基础动作。项目和脚本须声明 Bot API v2，录制需按帧配对决策结果。跨进程仅传可序列化数据 |
| [SDK 示例](../../framework/examples/allied-baseline/src/bot.ts) · [执行路径回归](../../framework/tests/src/runtime.test.ts) | 桌面的「盟军自动对战」直接运行该示例。停止后保留观测和手动接管。早期内置策略已于 [HOST03](verification.md#host03) 移除，历史结果仅供追溯。示例只依赖公开 SDK。 |
| [SDK CLI](../../framework/sdk/cli/index.ts) · [项目模板](../../framework/scripts/create-bot.mjs) | 已有外部项目生成、录制压缩、离线回放、[双局模拟](../../framework/sdk/README.md#offline)与[批量测试](../../benchmarks/README.md)。回放重算决策，历史反馈不会随新动作改变 |
| [Electron](../../apps/desktop/src/renderer/components/bot-manager.tsx) · [运行说明](../../apps/README.md) | 已有图形化创建、导入、构建、版本管理、运行、决策及地图调试、录制与逐帧对比 |

架构背景见 [ARCHITECTURE.md](../../ARCHITECTURE.md)。用户文档说明当前可用功能，路线图里的 API 名称均为拟议设计，交付后才写入 SDK 使用指南。

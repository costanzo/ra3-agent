# V1.0 分步开发清单

[当前交接](README.md) · [数据审计](world-data.md) · [验证方法与证据](verification.md)

每行是一项可交接任务。默认从上往下执行，阶段标题下列出依赖和入口。空框为待办，开始后追加「进行中」及剩余工作，受阻写「阻塞」或「待实机」及恢复条件。只有满足本行验收、相关回归通过且有验证记录后才勾选。任务不必对应单次提交。

每阶段同步公开 API 文档、可运行示例、自动化测试和错误处理。涉及接口时从 Rust、OpenAPI 一直核对到两个宿主。第三方示例只能使用发布包的公开导出。保持旧 Bot、旧录制可用，新增能力不可用时提供明确反馈。

<a id="world"></a>
## 第一阶段 · World 与集合查询

起点为现有 Snapshot。入口在 [SDK](../../packages/sdk/src/)、[Bridge 适配器](../../packages/runtime/src/adapters/bridge-adapter.ts)、[外部 Bot 映射](../../packages/runtime/src/bot/actions.ts)和 [Runner 测试](../../apps/bot-runner/src/runner.test.ts)。

- [x] **W01** 梳理 HTTP、WorldView、SDK 三层模型，记录来源、身份、完整性、可见性和模式差异。交付 [数据表及测试输入](world-data.md)。
- [x] **W02** 定义 World、Player、Unit、Building、Position 的公开类型和缺省语义。确定兼容旧 `onStep(snapshot)` 的入口，加入完整、缺失两类样本及旧脚本编译用例。验收时类型检查通过，能从公开包表达预期输入输出，不要求本步完成所有查询。
- [x] **W03** 补足玩家名单、归属、观测与控制 ID 关联、对象总数和完整性标志。从现有 HTTP 字段开始按需透传。测试空名单与未知名单、零单位玩家、截断、驻留、隐藏敌军和旧录制降级。
- [x] **W04** 构建每帧只读 World，按 `self/allies/enemies/neutral/map/game` 分组，提供按玩家索引、主基地、经济和生产视图。验证同一对象不重复、队友只读、主基地缺失可处理、跨局不复用旧索引。
- [x] **W05** 实现单位和建筑集合。提供 `ofType/excludeType/filter/take/first/count/exists`，以及适用的 `available/damaged/healthPercentage`。类型别名统一，集合不修改原数组。空闲状态仅在有可靠信号时提供，未知不得归为 idle。
- [x] **W06** 实现 `closestTo/furthestFrom/withinDistance/sortedByDistance/center`，支持点和带位置对象。测试空集、同距稳定顺序、距离边界、无效坐标和多个玩家同类单位。
- [x] **W07** 用新查询改写 `custom-manager` 和一个实用示例，保留旧版兼容样本。五个示例构建通过，CLI 离线回放与 Electron 观察可复现相同分组和决策。SDK 指南给出筛选最近单位、队友和建筑的完整用法。

<a id="managers"></a>
## 第二阶段 · 事件与可替换 Manager

依赖 W03–W07。对照 [内部 Manager 契约](../../packages/runtime/src/core/contracts/manager.ts)、[已有实现](../../packages/runtime/src/core/managers/)、[帧管线](../../packages/runtime/src/core/frame-pipeline.ts)和 [worker](../../packages/runtime/src/bot/worker.ts)。先完成基础事件，让 World 和事件可一起用于外部 Bot。

- [x] **M01** 建立逐局快照差分器。定义首帧基线、重复或乱序帧、断档恢复、暂停、重载、退局和换局处理。重复输入不重复通知，首帧已有单位不触发一批新建事件，跨局缓存清空。
- [x] **M02** 提供单位出现、确认创建或销毁、敌人发现和失去视野事件。区分未知、驻留、归属变化和死亡。缺乏可靠证据时仅报告观测变化，测试消失后重现和 ID 复用。
- [x] **M03** 提供建造开始、落地完成、生产完成、缺电与恢复、终局回调。列出每项证据来源，补缺失信号或显式标记不支持。队列取消不报完工，断开不报战败，持续缺电只触发一次。
- [x] **M04** 在 SDK/worker 固定回执、事件、Manager 更新、策略决策和结束清理的顺序。验证同步与异步回调、异常、超时、无事件订阅的旧脚本，CLI 和 Electron 对相同输入交付一致事件序列。
- [x] **M05** 实现公开 Manager 注册、依赖排序、替换和生命周期。测试重复名称、循环依赖、失败隔离与每局只清理一次。替换观察或规划模块不能绕过宿主权限。
- [x] **M06** 先接入 Unit、Building、Economy、Production、Map、Path、Enemy 的只读查询。明确 Resource、Action、Squad 的扩展点，在 B、A、S 阶段分别补全。把 `custom-manager` 改为替换默认实现的可运行示例，并用录制验证替换效果。

实现见 [SDK 事件与 Manager](../../packages/sdk/README.md#事件与-manager)。第三阶段已注册 [action](../../packages/sdk/README.md#任务与指令调度)，负责组织候选，实际发令与确认仍在宿主。第四阶段已注册 [resource](../../packages/sdk/README.md#地图与自动建造)，依赖地图与建筑查询。第六阶段已注册 [squad](../../packages/sdk/README.md#小队与策略)，每帧按当前可控名册维护编组。

<a id="actions"></a>
## 第三阶段 · 指令调度与行为

依赖 M04–M06。入口为 [行为组合](../../packages/sdk/src/behaviors.ts)、[外部调度](../../packages/runtime/src/bot/manager.ts)、[执行确认](../../packages/runtime/src/core/command-executor.ts)。保留每份快照最多一条自动指令和每轮最多 128 个候选的现有边界。

- [x] **A01** 为行为和 ActionManager 增加来源、优先级、有效期、任务 ID、取消与去重规则。保留普通 Action 数组和 `compose()` 的旧顺序。相同输入产生确定的候选顺序。
- [x] **A02** 统一单位、建筑、生产通道的占用与释放，定义资金预留接口。手动接管优先，旧帧、暂停、重载和换局不遗留可执行候选，在途确认不被重复提交。
- [x] **A03** 实现同级轮转与等待补偿。用持续防守、侦察和补员竞争的固定序列，验证紧急任务及时处理，持续可执行的普通任务在约定帧数内获选。记录边界及例外。
- [x] **A04** 明确已跳过、已提交、已确认、已拒绝、结果未知的状态转换。只对可证明未执行的暂时失败做有限重试。未知结果保留通道保护，覆盖迟到确认、超时、取消和重复回执。
- [x] **A05** 输出结构化决策记录，关联帧、行为、候选、选中原因、跳过原因、耗时和最终反馈。回放能对比确定性字段，计时单独展示，观察模式零发令。
- [x] **A06 · V0.1** 用外部 `allied-baseline` 组合警戒、侦察、防守和补员。补齐必要的侦察单位来源。演示验证并发与接管，Windows 单机记录移动、固守、训练的提交和效果确认，以及采样与回执延迟。区分外部示例和内置策略的结果。

<a id="building"></a>
## 第四阶段 · 地图分析与自动建造

依赖 W04、M06、A02–A06。入口为 [导航](../../packages/sdk/src/navigation.ts)、[选址](../../packages/runtime/src/core/managers/placement-manager.ts)、[开局执行](../../packages/runtime/src/core/opening-run.ts)和[建造适配器](../../packages/runtime/src/adapters/construction-adapter.ts)。先在一张已记录地图验证，再扩展地图。

- [x] **B01** 按对局加载地图边界、高度、水位与可用导航数据。统一世界坐标、格点和地图显示转换，区分陆地、水域、不可达与未知。切局丢弃旧地形，测试边缘和缺网格降级。
- [x] **B02** 建立出生位、己方与队友基地、候选敌方出生位、矿点与扩张点查询，接入 ResourceManager。按距离、可达性和已知威胁排序。用实机地图标注核对，区分推测和可见情报。
- [x] **B03** 补建筑占地、建造范围、地形冲突、矿点配对及已预留地块校验。生成多个候选并解释淘汰原因。未知地形不保证可建，游戏拒绝后有限换点，无合法位置则报告阻塞。
- [x] **B04** 扩展固定 `opening()` 为可配置 Build Order。加入步骤 ID、数量、前置条件、目标地点、取消与恢复。同步修改 `toIntent` 和建造确认。两座同类建筑分别验收，已有第一座不能使第二步提前完成。
- [x] **B05** 串联等待预算、入队、待放置、选址、提交和实际落地。覆盖资金中断、建造场消失、占地变化、手动接管、未知回执。只有新鲜观测确认预期建筑后才推进。
- [x] **B06 · V0.2** 外部示例从已展开建造场开始，无需人工录入坐标，完成发电厂、训练营、精炼厂。保留显式坐标入口。提交离线场景和 Windows 实机选址、队列、落地三类证据。

<a id="production"></a>
## 第五阶段 · 经济、扩张与生产

依赖 B06。复用 [生产规划](../../packages/runtime/src/core/production-planner.ts)、[内部经济模块](../../packages/runtime/src/core/managers/economy-manager.ts)和 SDK 补员行为。

- [x] **P01** 汇总可用资金、在途费用、队列剩余成本、预留预算及电力余量。建造与训练共用预算，测试并发预留、释放、未知资金和成本不重复扣除。
- [x] **P02** 实现按目标数量生产、多生产者选择、队列管理、暂停恢复和优先级。按现存、已排队、已提交分别计数，覆盖取消、损失补充和队列未知。
- [x] **P03** 让策略配置供电、攒钱、补员和扩张规则。验证缺电时调整顺序、资金不足时暂停非必要支出、资源恢复后继续且不重复下单。
- [x] **P04** 按官方示例需求扩展建筑与兵种目录。验证第二座精炼厂及后续生产设施的前置条件、成本、放置和可生产项。战车工厂等尚未支持项须先核实能力，文档标注适用范围。
- [x] **P05 · V0.3** 外部示例实机完成开局后持续生产、补充损失并扩张。保存一次资源不足到恢复的时间线，核对预算、队列和实际新增单位，无人工补单。 [实机时间线与上限](verification.md#p05)。

<a id="squads"></a>
## 第六阶段 · 小队、战斗与完整对局

依赖 P05。对照 [内置小队](../../packages/runtime/src/strategies/allied-baseline/squad.ts)、[内置进攻](../../packages/runtime/src/strategies/allied-assault/)和 [Agent 回归](../../apps/desktop/src/main/agent/agent.test.ts)。只处理单机游戏内的可用动作。S01–S05 已验收，见[动作能力表](../../packages/sdk/README.md#动作能力表)、[小队测试](../../apps/bot-runner/src/squads.test.ts)和[实机记录](verification.md#s05)。

- [x] **S01** 建立 SDK 动作能力表，逐项对照演示、原生和公开动作。补齐示例所需的移动、姿态、目标交互和技能接口，逐项验证回执。未支持动作提供原因，禁止向不可见对象发出目标操作。
- [x] **S02** 提供 SquadManager 的创建、编组、角色分配、集结、增援、撤回和解散。测试成员损失、手动释放和多个小队争用同一单位。
- [x] **S03** 将已知威胁、历史可见情报、路径、目标选择和小队行为接入可替换策略。历史位置标明观测时间，视野丢失时重新评估。回放覆盖无路、失联和目标切换。
- [x] **S04** 组合侦察、基地防守、集结和游戏内进攻任务，提供可配置切换条件和停止条件。验证任务切换后不遗留控制权，不阻塞经济任务。
- [x] **S05 · V0.4** 外部 Bot 在实机同时运行至少两个独立小队并持续生产。记录分配、任务切换、成员补充和接管恢复，核对同一成员无互相冲突的指令。
- [x] **S06 · V0.5** 补齐从初始基地车状态到 B06 的自动展开或等效开局路径，以及终局检测和状态清理。在一张地图从正常出生到自然结束完整运行，记录胜负来源，验证下一局全新实例。断线、人工退局另测，不计完成局。[实机通过](verification.md#s06-complete)。盟军外部 Bot 从已展开的正常出生状态自主经营和调度到官方自然战败，宿主回调、清理和下一局隔离齐全。矿车返厂稳定性和实机越坡留待发布前复验。

<a id="desktop"></a>
## 第七阶段 · Electron 开发者工作台

2026-12-13 调整顺序。当前使用 macOS，S06 保留 Windows 自然终局验收，离线场景与 D01–D06 已按[工作台验证记录](verification.md#desktop)通过。D01–D02 可独立提前，D03 依赖 A05，D04 依赖 B01。复用 [模板生成](../../scripts/bot-kit.mjs)、[项目管理](../../apps/desktop/src/main/bot-project.ts)和[机器人管理](../../apps/desktop/src/renderer/components/bot-manager.tsx)。按 AGENTS.md 使用 Impeccable 并检查实际渲染。

- [x] **D01** 抽取 CLI 与桌面共用的项目生成逻辑。提供新建项目、目录和模板选择、安装、构建、在 VS Code 打开及错误恢复。测试中文和空格路径、已存在目录、依赖失败、缺编辑器，不覆盖用户文件。
- [x] **D02** 显示 SDK、Runner、宿主兼容信息。实现版本检测、升级预览、失败回退和项目迁移说明。保留导入脚本、近期项目、文件重载和启动器入口。加载可信代码，重载默认仅观察。
- [x] **D03** 展示每帧行为和 Manager 耗时、当前任务、阻塞原因、候选、最终动作及回执。可按帧、对象和任务定位。限制记录容量，过期或切局时界面不混用两局数据。
- [x] **D04** 提供 SDK 调试圆、线、路径和文字，以及资源、威胁、任务图层。复用[对局地图](../../apps/desktop/src/renderer/components/match-map-panel.tsx)。验证不同窗口尺寸、坐标对齐、队友可见、敌方过滤、图层关闭和过期清空。
- [x] **D05** 接入录制、打开、逐帧查看及决策对比。区分录制的反馈和新策略预测，回放期间不向游戏发令。错误文件可诊断，CLI 和 Electron 能读取同一份录制。
- [x] **D06** 以全新目录走通新建、编辑、构建、观察、自动指挥、暂停、重载、停止、回放全流程。用户无需打开终端。记录安装前提、演示与实机差异，另验独立 Runner 不依赖 Electron。

<a id="release"></a>
## V1.0 · 集成验收与发布准备

依赖前七阶段。下面是里程碑验收条件，发布准备完成后再按项目安排决定对外发布。2026-12-13 已完成[独立项目、自动化和文档预检](verification.md#release-preflight)，并冻结[首个验收候选](verification.md#r01-candidate)。

2026-12-13 因 Windows 实机暂不可用，先在 macOS 完成[发布前验证](verification.md#offline-bench)。以下为 R02–R04 子任务，单独编号供交接，不增加 47 项里程碑分母。正式验收仍按[候选版本要求](release.md)执行。
- **T01** 已完成。扩展离线多地图、配置、可重复故障与恢复验证。
- **T02** 已完成。多局压力测试、内存与耗时、两份策略对照和自动报告。
- **T03** 已完成。独立交付包、CI、验收标准和使用文档。
- **T04** 已完成。修复干净安装后缺 Electron 运行时的问题。首个候选 `16a2432` 的 [Windows CI](https://github.com/costanzo/ra3-agent/actions/runs/49115367142) 完成打包、SHA-256 校验、解压 Demo 和上传。另有 [R01 本地独立构建](verification.md#r01-candidate)。
- **T05** 已完成 [Windows 原生诊断验收](verification.md#t05-native)。确认窗口响应状态、快照与指令时间线、进程资源采样、手动导出，以及采集异常和指令超时自动留档。
- **T06** 已完成工作台的批量测试、逐场景对比、实时与回放决策时间线、策略版本名称与持久化。见[验证记录](verification.md#p0-p1)。

- [x] **R01** 2026-12-16 用户将精炼厂全自动放置恢复为 V1.0 最高优先级。[验收口径](release.md#r01-验收口径)要求开局、扩张和补建均无人介入。保留地图、出生位、中等升阳、连续局数、自然结算和隔离要求。
- [x] **R02** [`86cd246` 独立复测](verification.md#rc-auto)完成。五个模板、旧版 Bot、旧录制、新 API、版本不兼容提示和公开 SDK 导入已核对。旧版脚本加载新 SDK 有一帧符合队列修复的行为差异，原包 9552/9552 一致。Windows 中文路径见[旧版 Node 兼容记录](verification.md#r02-candidate)。
- [x] **R03** 2026-12-18 [修复版 `b817bbd` 正式实机 9/9](verification.md#r05-b817bbd)。三图各连续三局自然结算，九局实例不同，末局后另用两局录制连续回放验证隔离。[旧版 `86cd246` 九局](verification.md#r03-matrix)、专项局与手放版单独留档。
- [x] **R04** [开发者指南](developer.md)和 SDK 参考随双包交付，涵盖教程、迁移、兼容表、常见故障、调试指南、架构和变更记录。解压链接、包版本、锁文件、离线安装、旧包回退及 D06 桌面流程均[通过复验](verification.md#rc-auto)。
- [x] **R05** 2026-12-18 完成本地验收。已[冻结 `b817bbd` 双包](verification.md#rc-recovery)，复查 W01–D06、R01–R04 和[正式九局](verification.md#r05-b817bbd)。[旧版问题](verification.md#r05-86cd246)通过[离线回归](verification.md#r05-recovery)和[两项定向实机](verification.md#r05-slope)。保留验证范围与已知限制，未对外发布。
  - [x] [无限岛离线预检](verification.md#r05-infinity-preflight)通过。独立解压包复现历史录制 18452 帧，逐厂核对返矿和越坡判据。历史录制不占本版正式局数。
  - [x] [同版三图九局](verification.md#r05-b817bbd)全部自然结算。23 座精炼厂全部自动落地。无限岛左右两侧都完成越坡推进，三局均有[补建厂返矿入账证据](r05-b817bbd-infinity.md#rebuild)。5 座补建厂中 2 座未确认交货。
  - [x] [补建阻塞](r03-86cd246-pool.md#补建阻塞)修复后，[无限岛第二局](r05-b817bbd-infinity.md#old-truck)电厂换址后补回首矿。[Pool Party 专项](verification.md#r05-slope)同一电厂订单三次被拒，间隔 1092 ms 后第四点成功，121 落地，122 清队列并继续建营。
  - [x] [训练拒绝后的重复提议](r03-86cd246-canals.md#训练拒绝与跳过)修复后，旧录制中 409 条重复提议消除。[专项实机](verification.md#r05-slope)中训练营 1652 的标枪兵请求收到 `tech_locked`，自动改选 1656，350 入队，406 出兵。
  - [x] 已评估 [Pool Party 空位重复进攻](r05-b817bbd-pool.md#换址与训练复核)、[Canals 长图撤退](r05-b817bbd-canals.md#commands)、移动超时和防守姿态重复提议。九局有 12 次移动观察超时，2230 条重复姿态提议被拦截。保留策略限制。

### 里程碑验收后的发布准备

- [x] **PUB01** 2026-12-18 按用户要求进入正式发布准备，单独记录，不改变 47 项分母。[本地发布目录](release.md#pub01)保留 `b817bbd` 双包原始字节，附发布说明、版本清单和校验文件。[复验通过](verification.md#pub01)。拟用标签 `v1.0.0`，Windows 组件未签名，尚未对外发布。
- [ ] **PUB02** 2026-12-18 进行中。把 `v1.0.0` 指向已验收的构建提交，推送主分支及标签，发布五份[已核验文件](release.md#pub01)，再核对公开下载。见[发布记录](verification.md#pub02)。

<a id="move"></a>
### R03 子项 · 绝对坐标移动

2026-12-14。用户要求先将常规移动改为提交目的地，由游戏选择路径。保留方向微调和旧录制，暂停 R03 后续实机。以下子项不增加主任务总数。[验证记录和恢复步骤](verification.md#move)

- [x] **MOVE01** 在 Game 加入 `MoveTo`，复用原生移动指令。Bridge 按当前对局地形计算 Z，拒绝缺地形和越界点。原生行走效果留 MOVE06。
- [x] **MOVE02** 同步 OpenAPI、Bridge、Runtime、SDK、Electron。`target` 与 `direction` 互斥，支持单兵、小队、坐标表单和指令记录。
- [x] **MOVE03** 逐单位跟踪起步、行进、到达、停滞、中断、失败。同目标抑制重复，受阻只允许重新提出一次。验证接管、过期、切局和发送未知保护。
- [x] **MOVE04** 验证 Rust Demo、离线模拟、旧录制与新录制、桌面操作和生命周期。检查生成类型、框架、Agent、工作台和压力测试。
- [x] **MOVE05** 迁移 `hello-bot`、`allied-baseline`、SDK 行为及内置侦察、集结、防守、撤退和推进。保留自定义路线选择权。
- [x] **MOVE06** [无限岛右侧单机实测通过](verification.md#move06)。三名维和步兵先后出发，各一条远距离坐标指令，绕坡、跨高地、从对侧下坡并到达各自 30 单位半径内。1082 帧仲裁复现。
- [x] **MOVE07** [重新冻结 `5ef4b67`](verification.md#move07)，核验独立项目包、Windows 包和 SHA-256。R01 地图预检、R02 独立兼容、R03 自动化及长局均通过。恢复 R03 双矿对照与九局矩阵，旧候选留档。

<a id="dock"></a>
### V1.0 最高优先级 · 精炼厂自动放置与停靠

2026-12-16 用户将全自动放置调回 V1.0。DOCK02–03 已通过，恢复 R03 正式实机。原生技能、卸载与拒绝的回归缺口留给 R05 评估。

以下子项不增加里程碑分母。2026-12-15 用户明确要求所有游戏指令只走 API，不允许鼠标或键盘模拟，也不自动回退到前台操作。

- [x] **DOCK01** [手动及混合对照](verification.md#dock01)完成。用同一矿点、同一落点区分入队、放置、返厂、实际停靠及资金变化。保留重播与轨迹。
- [x] **API01** [工作区移除模拟输入](verification.md#api01)。更新 Rust、契约、Electron、文档和旧像素请求拒绝用例。仅有 Demo 的能力明确标注。
- [x] **DOCK02** [全自动实机短测通过](verification.md#dock02-auto)。保留 `/v1/production` 和 SDK，盟军精炼厂改用本地玩家放置命令。无限岛同址两厂原始重播各有一条 521，存档中每厂有 6 个排队点和 7 条接触记录。两车均完成至少两轮，合计收入 2500。无建筑偏移或矿车指令。
  - 历史依据见[16 局轨迹](verification.md#dock02)、[预览取消](verification.md#dock02-preview)、[存档核对](verification.md#dock02-save)、[玩家命令](verification.md#dock02-commands)、[重播对照](verification.md#dock02-replay)和[手动交接](verification.md#dock02-handoff)。改写的重播曾资料不同步，不能计入验收。
- [x] **DOCK03** [全自动完整局 `b525d406`](verification.md#dock03-auto)通过。无限岛盟军自然战败。双矿和一次同址补建均自动放置，三车共返厂 122 次，余额增长。补电、生产、按 ID 坐标移动、越坡和三队调度均有记录。[手放完整局](verification.md#dock03-manual)单独留档。
  - [x] 原版完整局离线复盘一致。无建造场时恢复供电后继续训练的修复通过离线对照。技能和容器校验已补合成用例。旧像素请求由 Demo 拒绝。
  - [x] 旧局两次 `input_unavailable` 均有独立拒绝回执，后续调度跳过另计。本局未复现，有一次移动观察超时。
  - [x] [R03 无限岛首局](r03-86cd246.md)无建造场、仍有电时确认训练 9 次，含 3 次仅余 25 电力。第三局旧车向同址补建厂返矿 28 次，已补审计回归。
  - [x] [旧版 Canals of Carnage 第二局](r03-86cd246-canals.md#运营与异常)仅确认失去建造场后仍能训练。[修复版第二局](r05-b817bbd-canals.md#reinforcement)补齐无建造场、供电不足后恢复补员的实机证据。用电下降后余电 25，训练营两笔维和步兵实际入队，第一笔出兵可见。
  - [x] R05 已完成[原生接口范围评估](verification.md#r05-native-scope)。Windows 合成快照覆盖技能和卸载校验。技能施放、按乘员 ID 卸载与无能力拒绝仍缺实机证据，专项发令需另行授权。
- **DOCK04** 包摘要、重测与跨局隔离合并回 R03，不重复设置验收条件。

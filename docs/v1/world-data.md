# W01 · World v1 数据来源审计

下方审计表保留 `d2b5fa0` 的原始结论，用于理解旧录制和升级差异。当前实现见 [World v1](../../framework/sdk/src/world.ts) 和[使用指南](../../framework/sdk/README.md#world-v1-查询)。

## GEN09 展开、生产和协议观测

- [共享目录](../../contracts/game-catalog.json)中的 `deploysInto` 关联十种核心及对应建筑。三阵营海陆基地车由 `deploysYard` 标识。仅本地单位在已有读数为「部署中」时设置 `deploying`，即使控制句柄消失也保留观测。核心不加入旧的 `deployment` 基地车集合。原生单位明细不足时，仅在 `unitRoster` 数量、唯一 ID、模板和明细一致时补发 `roster.self.unitIdentities`。身份名单可验证展开前后核心是否在场，不提供位置、控制权或生产完整性。
- [原生生产](../../apps/launcher/game/src/catalogs/production.rs)按每座己方生产建筑逐项返回 `requirements`。20 项产品有科技要求，41 项有前置建筑，其中 3 项有多个建筑前置。任一可替代升级为真则满足，全部为假才是缺失，其余为未知。未就绪时不猜测科技。建筑前置按已完成建筑的规范 ID 计算，原禁用文案仍保留首个原因。
- `building.productionOptions` 与 `productionQueue` 仅从己方明细生成。缺少队列项 ID 时不按名称或顺序编造。演示支持按 UUID 操作队首，离线模拟只报告已有模拟进度。`activatableProtocols` 由演示来源、支持状态、已选协议及冷却决定，不会从原生目录推测施放能力。

## GEN07 对空与容器观测

- 单位的 `targetKind` 扩展为 `infantry | vehicle | aircraft`。飞机模板分类不提供起降状态。变形载具保留原始分类，结合本帧形态判定能否对空指定。友方伪装依赖可核对的玩家归属、目标 ID、步兵分类及存活状态。
- `evacuations` 按已知的 `unloadContainerId` 分组，要求完整的本地单位明细。缺失身份或容器能力时不合成普通控制句柄。队列中的实际产品数量与请求的批次上限分开计算。

## GEN01–GEN05 实现差异

- [共享目录](../../contracts/game-catalog.json)与当前 `trainable` 共同决定可训练和可建造的选项。`disabledReasons` 保留本帧的禁用说明。升阳建造场可同时出现在 `producers` 和 `yards`，共享一个队列。
- 旧步兵、车辆、轰炸机集合继续可用。`actors` 和 `maintenance` 补充本地对象的原生能力，World 通过控制 ID 关联。缺失数据保留只读。各阵营和动作的验证边界见[能力矩阵](platform.md)。

## W02–W07 实现差异

- W02、W04 在 Bot 进程通过 `createWorld(snapshot)` 创建只读视图，保留旧 `onStep` 签名。按玩家索引，只有恰好一座已观测建造场时才返回 `mainBase`。
- W03 复用现有 HTTP 字段。Runtime 增加 `roster`，区分未知名单、空名单和零单位玩家，提供本地及队友的单位和建筑总数、完整性及中立建筑统计。敌方名单只传 ID，明细保留可见性过滤。建筑透传血量。旧快照通过对象归属推断部分名单。
- W03 为本地观测提供显式 `controlId`。旧录制缺名单时才尝试用相同 ID 和已知类型关联。用 `unit.control.id` 提交候选。无可靠空闲信号，未提供 idle 查询。
- W05、W06 提供[集合与空间查询](../../framework/sdk/src/collection.ts)，支持 SDK、演示、原生已识别模板[别名](../../framework/sdk/src/catalog.ts)。W07 用例见 [world.test.ts](../../framework/runner/src/world.test.ts)。

## B01–B05 实现差异

- [地图解析](../../apps/launcher/game/src/profiles/steam_tuc_112/terrain.rs)读取地图静态对象。新版 `/v1/map` 在 `terrain.landmarks` 提供 `starts` 和 `oreNodes`。它们表示地图文件中标注的位置，不包含玩家归属、矿量或当前占用。缺失时不能用中立建筑补齐。
- [BridgeClient](../../framework/runtime/src/bridge-client.ts) 按局异步获取地图，两个宿主把对应地形送入 Bot。缺地形与缺导航网格分别处理，见[地图与自动建造](../../framework/sdk/README.md#地图与自动建造)。
- `yards` 增加位置与禁用种类。外部带 ID 的建造步骤按数量和目标位置分别确认。内置策略与旧式无 ID 步骤保留原来按种类补齐的规则。

## 先区分三种模型

1. [Bridge 响应](../../apps/launcher/bridge/src/api/telemetry.rs) 由[原生映射](../../apps/launcher/bridge/src/native/mapping.rs)或[演示采集](../../apps/launcher/bridge/src/demo/capture.rs)生成。HTTP `/v1/snapshot` 对应 [OpenAPI Snapshot](../../contracts/openapi.yaml) 和 [feed.ts](../../framework/runtime/src/feed.ts)。
2. [readFrame](../../framework/runtime/src/adapters/bridge-adapter.ts) 校验时效、归属与可见性，构造内部 [WorldView](../../framework/runtime/src/core/contracts/world.ts)。[readConstruction](../../framework/runtime/src/adapters/construction-adapter.ts) 负责开局建筑识别。
3. [snapshotForBot](../../framework/runtime/src/bot/actions.ts) 导出 [SDK Snapshot](../../framework/sdk/src/index.ts)。[Bot worker](../../framework/runtime/src/bot/worker.ts) 在新局创建 Bot，先投递指令结果再调用 `onStep(snapshot)`。[回放](../../framework/runner/src/cli.ts) 直接读取此层快照和历史结果，不再读取 HTTP。

## 字段流向与缺口（W01 历史基线）

| 领域 | HTTP → Runtime → SDK 现状 | 对后续实现的约束 |
| --- | --- | --- |
| 对局 | `matchId`、`sequence` 透传，`capturedAt` 从 RFC 3339 转 Unix 毫秒。模式由宿主加入 | 采样时间不能当游戏计时。断开、未入局、等待、过期均无可决策 World。当前 SDK 缺终局胜负 |
| 玩家 | `player.id`、`allies[].player.id`、`enemies[].playerId` 随观测对象传出。SDK 无独立玩家名单 | HTTP 中关系表缺失或 null 表示未知，空数组表示无人。适配器遍历时均回退为空数组，无法从 SDK 还原空军队的玩家。W03 补可选名单及完整性 |
| 可观测单位 | 三方单位进入 `observedUnits`，包含归属、类型、位置、驻留标志、可选血量和 ID。敌军同时进入 `visibleEnemies` → `enemies` | 敌军仅接收本地可见且未驻留对象，避免二次拼接重复计数。类型可能是名称或十六进制模板 ID。不要把未公开的运行时字段当作 SDK 契约 |
| 可控单位 | 本地可控维和步兵、标枪兵和警犬进 `soldiers/dedicatedScouts` → `units`。演示用 `control.instanceId`，原生用 `nativeId` 的字符串形式 | 观测 ID 依次取 `observationId`、`nativeId`、`control.instanceId`。不能盲目假设两套 ID 相同。按明确映射关联，无法关联时保持只读。可操作与空闲分开 |
| 完整性 | HTTP 单位、建筑明细各有 100 行上限。另有计数和可选 `unitRoster`。内部 `infantryRoster` 由明细构造，外部无完整名册 | 不能从单帧消失推断阵亡。区分截断、缺帧、换主、驻留、失去视野和确认销毁。缺稳定 ID 时仅做帧内查询 |
| 建筑 | 自己、队友、本地可见敌方建筑及 `mapBuildings` 汇入 `buildings`，含 `ownership`、`constructionYard` 和可选 ID | 中立科技建筑不能当作矿点。主基地可能未展开或有多座。记录选取规则，无法确定时返回未知 |
| 经济 | 本方 `credits/power`、队列和单位明细经 [productionInput](../../framework/runtime/src/core/production-planner.ts) 形成 `economy`。现存和在训统计限两种步兵 | 资金 null、队列 null 和 `complete=false` 分开处理。队列剩余费用依据已知成本及进度估算。 |
| 协议（AIR02） | 本方 `player.protocolPoints/protocols/selectableProtocols` 进入公开 `Snapshot` 与 `World.self`，见 [SDK](../../framework/sdk/src/protocols.ts) | 缺失与空数组含义不同。只允许在受支持的原生盟军单机对局中购买当前开放的一阶协议。以新快照中的已选 ID 确认 |
| 训练 | `trainable/production` → `production.producers` → `producers`，包含可用成本与队列 | 空队列、未知队列和未知队列项不同。指令确认入队与单位生产完成分开跟踪 |
| 建造 | 支持的原生构建读取盟军建造场、成本和队列 → `yards/structures`。目前识别发电厂、训练营和精炼厂 | `opening()` 和 `toIntent()` 均有同类建筑限制。多座建筑还需改计划、宿主校验及落地确认。SDK 未完整暴露禁用原因和建筑数据完整性 |
| 位置与地图 | SDK `Point` 提供 XY，`Location` 含 Z。`/v1/map` 的地形独立于快照。演示有 `navigationGrid`，[原生采集](../../apps/launcher/bridge/src/native/runtime.rs) 当前置为 `None` | 地形预览不能证明可通行或可建造。缺网格时现有 `nextStep` 用直接方向。出生位、矿点、扩张点和建筑占地仍需来源与实测 |
| 操作 | `canControl/canTrain/canBuild` 和各对象 `available` 表示候选资格。SDK 动作为 `move/hold_ground/train/build/place` | [宿主](../../framework/runtime/src/bot/manager.ts) 还会复核最新帧、控制权、在途指令与优先级。内置策略或桌面手动操作的能力不能直接视为外部 Bot 能力 |

## W02 的最小测试输入

| 输入 | 最低断言 |
| --- | --- |
| 完整对局 | 本地有一名可控单位和一个只有观测的对象，队友与自己有同类型单位，可见敌军同时在两份 SDK 数组出现，中立建筑无玩家 ID。查询按归属隔离，敌军不重复，只有本地可控单位可发令 |
| 缺失数据 | 旧录制没有新增字段，缺 ID、血量、建造场或生产队列。查询不抛异常，未知值不伪装成零、空闲、完成或可操作 |
| 后续适配器用例 | 在 HTTP 层分别输入未知名单、空名单、无单位队友、敌人不可见、超出明细上限，再检查 W03 输出。用两局相同对象 ID 复用验证 M01 状态隔离 |

本表用于第一阶段回归。连续快照、暂停及重置语义将在 [M01](plan.md#managers) 继续验证。

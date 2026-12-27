# RA3 Agent 项目架构

RA3 Agent 显示红色警戒 3 战况，并在 Windows 上支持通过本地 HTTP 按游戏对象 ID 和世界坐标提交指令。Rust 启动器内置 Bridge，Bridge 管理游戏状态和最新快照。Electron 负责轮询和展示。Windows 原生模式为匹配的 Steam TUC 1.12 构建探测对局和本地玩家，采集可识别的单位与资金。

## 进程与数据流

```mermaid
flowchart LR
    Game["RA3 游戏进程与可执行文件"]
    Demo["演示数据"]

    subgraph Launcher["Rust 启动器进程"]
        CLI["CLI"]
        Reader["game crate"]
        Capture["Bridge 轮询任务"]
        State["GameState"]
        HTTP["Axum HTTP"]
        CLI -->|调用 Bridge Rust 入口| Capture
        Reader -->|返回对局观测| Capture
        Capture -->|更新| State
        State -->|读取当前状态与快照| HTTP
        HTTP -->|提交操作| Capture
        Capture -->|核对对局并发送操作| Reader
    end

    subgraph Desktop["Electron 桌面应用"]
        Main["Electron 主进程"]
        Preload["preload"]
        Renderer["渲染进程"]
        Main -->|IPC| Preload
        Preload -->|window.ra3| Renderer
    end

    Game -->|Windows 只读对局与单位采集| Reader
    Reader -->|原生指令与后台声音控制| Game
    Demo --> Capture
    HTTP -->|127.0.0.1:38133 · HTTP JSON| Main
```

启动器可以独立运行，也可以由 Electron 托管。Bridge 与启动器在同一进程中运行，Game 库通过 Windows API 从外部读取匹配构建的对局状态与单位数据。两个应用通过固定的本地回环地址 `127.0.0.1:38133` 通信。[启动方式](apps/README.md)

## 模块职责

| 模块 | 职责 | 实现 |
| --- | --- | --- |
| `apps/launcher/cli/` | 解析启动模式、调用 Bridge 入口并处理退出信号。 | [CLI 入口](apps/launcher/cli/src/main.rs) |
| `apps/launcher/bridge/` | 轮询游戏观测、维护对局状态和最新快照，并提供 HTTP 服务。 | [Bridge 入口](apps/launcher/bridge/src/lib.rs) · [原生轮询](apps/launcher/bridge/src/native/runtime.rs) · [状态存储](apps/launcher/bridge/src/state.rs) · [HTTP 路由](apps/launcher/bridge/src/api/http.rs) |
| `apps/launcher/game/` | 检测 Windows 游戏进程、校验构建、采集对局数据，并读取和控制当前游戏进程的后台声音。 | [进程访问](apps/launcher/game/src/platform/windows/process.rs) · [对局识别](apps/launcher/game/src/profiles/steam_tuc_112/observation.rs) · [后台声音](apps/launcher/game/src/profiles/steam_tuc_112/sound.rs) |
| `apps/desktop/` | Electron 主进程负责窗口和 HTTP 轮询，preload 暴露状态订阅与操作 IPC，React 渲染层用 shadcn/ui 展示数据。 | [主进程](apps/desktop/src/main/index.ts) · [HTTP 客户端](framework/runtime/src/bridge-client.ts) · [preload](apps/desktop/src/preload.ts) · [渲染入口](apps/desktop/src/renderer/index.tsx) |
| `framework/` | npm workspace，包含 SDK、Runtime、Runner、模型客户端和战局参谋。示例随框架构建。 | [工作区清单](framework/package.json) · [构建脚本](framework/scripts/build.mjs) · [Runner](framework/runner/src/cli.ts) |
| `contracts/` | 维护 HTTP 路由、字段和响应，共享三阵营对象、生产关系及能力定义。 | [OpenAPI 契约](contracts/openapi.yaml) · [游戏目录](contracts/game-catalog.json) |

### 游戏目录和脚本边界

[游戏目录](contracts/game-catalog.json)保存模板 ID、变体、阵营、科技前置、生产选项、技能、模式、指定攻击限制与协议。[Cargo 构建脚本](apps/launcher/game/build.rs)生成 Game 静态表，[SDK 生成器](framework/scripts/generate-catalog.mjs)生成公开类型和目录。原生派发细节仅供 Launcher 使用。生成文件随构建更新，提交共享源文件即可。桌面显示与参谋从同一目录取名。

目录表示平台认识的对象，实际能力来自每帧快照。Runtime 将快照映射为 SDK 数据，保留旧的步兵、车辆与轰炸机视图，通过 `actors`、`evacuations` 和 `maintenance` 补充本地对象能力。脚本返回提案，宿主复核当前对象、可见性、手动接管和预算，最后由 Bridge 根据当前快照校验命令。[能力矩阵](docs/v1/platform.md)区分已登记、可提交、可确认和待实机项。

[Runtime 命令说明](framework/runtime/src/command-labels.ts)统一生成脚本候选、桌面计划、日志与回放的动作说明。单个单位技能由当前能力和目标种类决定。部署建造场与整组撤出使用专项动作，防止绕过建造条件和成员接管检查。

独立项目直接由桌面或 Runner 加载。随平台发布的模板由[示例发现脚本](framework/scripts/examples.mjs)读取 `framework/examples/*/bot.json`，支持多文件源码。桌面、建项工具和 Windows 打包读取同一份 `artifacts.json`。普通策略迭代无需修改宿主或重打平台包。

### Rust workspace 与进程生命周期

`apps/launcher/` 是 workspace 根目录。三个成员 `cli`、`bridge` 和 `game` 各自持有清单和源码，共用根目录的 `Cargo.lock`。依赖版本统一写在根清单的 `[workspace.dependencies]`，成员通过 `workspace = true` 继承。Windows 上的编译依赖方向为 `cli → bridge → game`。[workspace 清单](apps/launcher/Cargo.toml)

CLI 通过 Cargo 路径依赖直接调用 Bridge 的 `run`，传入运行模式和退出回调。Bridge 在 Tokio 运行时中启动采集任务和 Axum 服务。独立运行时，Ctrl+C 通知 Bridge 关闭 HTTP 服务并停止采集。[CLI 入口](apps/launcher/cli/src/main.rs) · [Bridge 生命周期](apps/launcher/bridge/src/runtime.rs)

Electron 预加载时读取演示偏好。主进程等待首次轮询，优先复用现有 Bridge，否则按偏好自动启动。切换模式时先停止机器人和录制，等待旧连接断开、快照清空后再启动新进程。启动和重连均不加载已保存的机器人或授予自动指挥权。创建子进程时指定 `--desktop` 并通过环境变量 `RA3_AGENT_DESKTOP_MODE` 提供模式。托管进程同时监听标准输入，管道关闭就退出。桌面端等待最多 3 秒后再强制终止自己启动的进程。外部启动器只通过 HTTP 连接。[桌面托管](apps/desktop/src/main/bridge-launcher.ts) · [停止流程](apps/desktop/src/main/launcher-process.ts)

### Rust 内部边界

Bridge 的启动与关闭由 `runtime.rs` 装配。`CommandService` 按模式选择演示后端或 Windows 原生通道。其他平台的原生模式明确标记为不可用。命令错误在 Bridge 内部使用 `Reason`，由 HTTP 层统一映射状态码和响应。原生通道用一个并发许可覆盖命令执行期间，持续采集的任务可以同时检查对局是否已经变化。

| Bridge 模块 | 职责 |
| --- | --- |
| `api/` | HTTP 路由、请求解析、响应模型和序列化。 |
| `commands/` | 命令服务、串行请求通道、快照校验和错误转换。 |
| `state.rs` | 对局身份、快照序号、新鲜度、状态发布与受锁保护的更新入口。 |
| `native/` | `runtime.rs` 调度轮询，`session.rs` 跟踪进程与构建，`capture.rs` 管理对局和样本，`terrain.rs` 异步读图，`control.rs` 分派操作，`sound.rs` 管理声音。 |
| `demo/` | 演示循环、生产队列与单位操作模拟。 |

演示后端独立保存模拟状态。采样和命令执行都先取得模拟锁，再取得状态锁，以同一顺序更新模拟与快照。切局后首份有效样本重建模拟状态，旧对局请求和过期快照在进入更新回调前被拒绝。命令回执递增快照序号，快照的新鲜度继续依据采样时间。

| Game 模块 | 职责 |
| --- | --- |
| `session.rs` | 协调进程身份、构建校验、观测和操作，提供现有公开接口。 |
| `model/` | 观测、单位、建筑、能力、命令和错误类型。 |
| `platform/windows/` | Windows 进程发现、句柄、内存访问和窗口响应检测。 |
| `memory.rs` | 32 位地址校验、指针检查和字节解析。 |
| `catalogs/` | 单位、建筑、生产选项与盟军技能元数据。建筑变体映射到统一类型 ID，生产前置按 ID 匹配，名称只用于展示。 |
| `profiles/steam_tuc_112/` | 已验证构建的内存布局、对局读取、能力读取、声音实现和命令执行。 |

构建内的 `commands/` 将执行流程、参数编码、引擎入口校验和回调安装分别放在 `mod.rs`、`encoding.rs`、`profile.rs`、`callback.rs`。共享命令状态与动作编号定义在 `protocol.rs`，汇编保存在同目录的 `command_callback.s`。回调记录布局、操作编号和引擎地址共同构成与游戏进程通信的约定，修改时需要一起核对。

Game 模型独立于平台和构建实现。Windows 平台模块使用模型定义的操作类型，游戏会话层组合平台模块与具体构建。Bridge 使用 Game crate 的公开接口，并通过原生映射模块生成 HTTP 数据。

## 数据来源与状态

| 模式 | 数据来源 | 当前行为 |
| --- | --- | --- |
| `--native`（默认） | Windows 进程列表、PE 头及匹配构建中的游戏数据。 | 每轮采集按 100 毫秒定时，识别到本地玩家后尝试采集单位。其他平台下保持 `waiting_for_game`。 |
| `--demo` | Bridge 内部生成的玩家与单位样本。 | 循环展示菜单、载入、对局和退局。演示对局中每 100 毫秒发布样本，随后暂停发布以呈现过期状态。 |

构建指纹由 PE 头中的机器类型、时间戳、映像大小和入口地址组成。Game 库还检查完整文件的 SHA-256，仅对匹配的 Steam TUC 1.12 构建启用对局探测。它用对局、脚本引擎、地图和本地玩家信号交叉检查，连续读取两次一致时向 Bridge 返回对局结果。[构建指纹](apps/launcher/game/src/profiles/steam_tuc_112/build_info.rs)

资金读取参考 Ra3-Copilot 的 Steam 版读取位置。Game 库沿本地玩家的资源列表读取第一项，校验 `Money` 类型和玩家归属，并按游戏界面的规则计算显示金额。可用金额随对局状态发送，退局或读取结果不明确时清除。[Game 资金读取](apps/launcher/game/src/profiles/steam_tuc_112/credits.rs) · [参考项目](https://github.com/ProbiusOfficial/Ra3-Copilot)

Game 库从玩家名单和本地玩家的关系表识别队友，再遍历一次对局的 `Thing` 对象链表，按本地玩家和队友归属筛选单位。每位玩家最多返回 100 条坐标有效的记录。模板清单由 EA Mod SDK v3 的三阵营常规单位、部分变体和帝国移动核心整理。Game 将轻量对局身份探测与完整采集分开。完整采集前后核对对局身份和队友名单，单位扫描失败时保留已核实的对局身份。可用的队友资金和单位随同一份快照发布。[玩家关系](apps/launcher/game/src/profiles/steam_tuc_112/players.rs) · [单位读取](apps/launcher/game/src/profiles/steam_tuc_112/units.rs) · [EA Mod SDK v3](https://www.cnclabs.com/downloads/details/1513/)

`GameState` 是启动器进程中的共享状态。Bridge 的采集任务写入，HTTP 处理器读取。它保存当前对局及其最后一份快照。每场新对局分配一个 UUID（`matchId`），首份样本的 `sequence` 为 1，后续每发布一份样本递增一次。退出或切换对局时清空旧快照。

快照包含采集时间、玩家资金、己方单位数量，以及单位类型和世界坐标。原生采集开始时记录时间，Bridge 以单调时钟计算新鲜度，样本满七秒后标为 `stale`。过期快照依然属于当前对局，可以继续读取并在界面上标记过期。[状态存储](apps/launcher/bridge/src/state.rs)

新局开始时，地形和预览图在独立的阻塞任务中读取。短暂读取失败后分别等待 250、1000、3000 毫秒重试，格式无效或不支持时停止。读取前和写入缓存时均检查对局标识，丢弃退局或切局后迟到的结果。[地形加载](apps/launcher/bridge/src/native/terrain.rs)

## HTTP 与 Electron

Bridge 在本地回环地址提供状态、快照和操作接口，响应带 `Cache-Control: no-store`。Windows 原生单位和生产指令共用一个执行名额，镜头定位独立限为一次一个请求，繁忙时拒绝排队。原生对局按对象 ID 和世界坐标执行指令，不模拟鼠标或键盘。暂不支持的动作明确返回失败。操作期间持续核对游戏与对局身份。[HTTP 路由](apps/launcher/bridge/src/api/http.rs) · [窗口响应检测](apps/launcher/game/src/platform/windows/input.rs)

| 接口 | 响应 |
| --- | --- |
| `GET /v1/status` | 返回 `200`，包含数据来源、构建及兼容状态、对局阶段、快照状态、当前对局 ID、已识别的本地玩家 ID，以及可用的本地玩家金额。 |
| `GET /v1/snapshot` | 有当前对局快照时返回 `200`，响应标明 `fresh` 或 `stale`。暂无可用快照时返回 `503` 和 `reason`，例如 `waiting_for_game`、`capture_unavailable` 或 `not_in_match`。 |
| `GET /v1/map`、`GET /v1/map/{matchId}/preview` | 读取当局地形和预览。未就绪或不可用时返回 `204`。 |
| `GET /sound`、`PUT /sound` | 读取失焦音频状态，或使用当前 `sessionId` 更新后台声音设置。 |
| `POST /v1/control` | 为当前对局申请、续期、释放或显式接管指挥权。Bridge 在同一把写锁内校验对局与租约。`control_busy` 返回本次冲突的 `conflictId`，只可用于确认接管。 |
| `POST /v1/camera` | 预览功能。按 `matchId` 和 `target: {x, y}` 校验当前单机遭遇战的新鲜快照、地图和坐标。按游戏镜头边界限制中心，读取游戏计算出的视角中心后确认。成功回显请求，无法确认时返回 `command_unconfirmed`。不经过 Bot 指挥、选中或手动接管逻辑。[原生实现](apps/launcher/game/src/profiles/steam_tuc_112/camera.rs) |
| `POST /v1/move` | 使用己方单位的 `nativeId`，指定绝对世界坐标 `target` 或通过 `direction` 微调 100 个世界单位。Bridge 使用同一份新鲜快照关联的地形对目标高度做双线性插值。Game 验证 Steam 1.12 的引擎入口和单机遭遇战模式。首次执行时安装命令回调，随游戏进程结束释放。回调在模拟线程重新核对单位归属，执行限时指令并确认引擎调用。 |
| `POST /v1/unit-command` | 演示模式按单位实例执行坐标移动、方向微调、设置姿态或切换模式。回执提供等待后续快照的序号。 |
| `POST /v1/native-unit-command` | 单机遭遇战按己方单位 ID 设置姿态、指定模式、攻击或使用已公布的技能。攻击和技能以敌军为目标时都要核对当前可见性。 |
| `POST /v1/production` | 按建筑实例操作生产。支持的动作由数据来源和生产者能力决定。 |
| `POST /v1/hud-action` | 原生模式根据己方单位 ID 查找支持卸载的容器并直接卸载。主动协议释放仅在 Demo 可用。 |

[实时会话](framework/runtime/src/live-session.ts)统一处理 Electron 和 Runner 的轮询、指挥权和发令队列。每个宿主可以独立观察。自动指挥和手动操作都必须取得当前对局的[租约](apps/launcher/bridge/src/state/control.rs)，上述五个单位、生产和 HUD 接口要求 `X-RA3-Control` 请求头。声音与镜头独立。租约在最后一次申请或续期的 5 秒后失效，正常轮询约每秒续期一次。暂停、退局、切换机器人或退出宿主时主动释放。显式接管必须匹配用户确认时的冲突，旧请求无法接管新持有人。原生发令在排队前和提交前检查指挥权。已提交的操作仍可能生效。

主进程和独立 Runner 并行读取 `/v1/status` 和 `/sound`，仅在对局阶段为 `in_match` 时查询 `/v1/snapshot`。每轮结束 100 毫秒后发起下一轮，每个请求的超时为 1.25 秒。主进程以 `matchId` 匹配状态和快照，避免对局切换时展示另一场的数据。状态请求失败时标记启动器断连。快照或声音请求单独失败时仍保留连接状态。[HTTP 客户端](framework/runtime/src/bridge-client.ts)

地形就绪后，主进程随当前对局的下一次通知发送 `mapReady`。视图以数据来源和对局 ID 区分地图，在地形加载后重新计算坐标范围。进入回放、模拟或批量测试时会废弃已排队的实局操作，离线任务结束后也不会补发。

preload 提供 `window.ra3.getFeed()` 读取当前数据，以及 `window.ra3.onFeedChanged()` 订阅后续更新。React 用 `useState` 保存一份最新战况，用 `useEffect` 建立和释放 IPC 订阅。渲染进程启用沙箱和上下文隔离，并区分启动器断连、已连接但暂无快照，以及有数据但快照已过期等状态。[主进程](apps/desktop/src/main/index.ts) · [preload](apps/desktop/src/preload.ts) · [界面状态](apps/desktop/src/renderer/index.tsx)

## TypeScript Agent

共享运行时位于 `framework/runtime/src/`，由 Electron 主进程或独立 Node.js CLI 托管，使用 Bridge OpenAPI 提供的观测和动作。每局装配及有序更新参考 AresSC2 的 Hub，任务认领和生命周期参考 Sharky 的 Manager 与 MicroTask。盟军策略沿用受 CommandCenter 和 UAlbertaBot 启发的编队、生产规划和交战评估。

| 目录 | 职责 |
| --- | --- |
| `core/contracts/` | 定义 `AgentManager`、战场视图、共享观测、动作意图、策略与桌面状态。 |
| `core/` | `AgentRuntime` 管理对局、模式和快照。`match.ts` 装配每局 Manager。`FramePipeline` 先更新共享观测，再运行任务并仲裁命令。 |
| `core/managers/` | `SquadManager` 分配防守小队，`ScoutManager` 推进巡逻，`BuildOrderManager` 决定开局步骤，`ProductionManager` 负责补员。 |
| `core/managers/` | `StrategyManager` 选择策略，`UnitRoleManager` 管理认领和手动接管。 |
| `strategies/allied-baseline/` | 框架内部策略，提供开局顺序、补员目标与预算、编队与局部交战评估、侦察规则，以及各任务的候选优先级。 |
| `strategies/allied-sentry/` | 扩展示例。组合内置侦察与自定义步兵警戒任务，警戒任务认领空闲步兵并下达固守指令。 |
| `strategies/allied-assault/` | 进攻策略。认领 3 名维和步兵、2 名标枪导弹兵和 2 条警犬，按队列补员，满编集结后推进。 |
| `adapters/` | 把 Bridge 快照转为战场视图，过滤未确认可见的敌军，并把意图转换成演示或原生模式的请求。 |

```mermaid
flowchart LR
    Bridge["BridgeClient"] --> Adapter["Bridge 适配"]
    Adapter --> Runtime["对局运行时"]
    Runtime -->|核对回执后处理新快照| Pipeline["FramePipeline"]
    Strategy["每局策略"] -->|任务 Manager 与优先级| Pipeline
    Pipeline -->|每份有效快照更新| Observations["共享观测 Manager"]
    Observations --> Tasks["任务 Manager"]
    Tasks <-->|认领与释放| Claims["UnitRoleManager"]
    Tasks -->|候选意图| Pipeline
    Pipeline -->|每份快照最多一条自动命令| Executor["命令执行器"]
    Executor --> Gate["发送仲裁"]
    Manual["手动操作"] --> Gate
    Gate --> Adapter
```

### 共享观测 Manager

| Manager | 可查询数据 |
| --- | --- |
| `UnitManager` | 按归属、模板 ID 和距离查询当前观测到的单位。 |
| `MapManager` | 查询已观测建筑和 Bridge 提供的可选地面通行网格。 |
| `IntelManager` | 查询当前可见的敌军。按玩家和观测 ID 保留最近 15 秒的目击历史。 |
| `BaseManager` | 以已观测的己方建造场为基地定位，汇总其周围 350 世界单位内的可见敌军。 |
| `ThreatManager` | 按基地周围的可见敌军数量排列防守优先级，同数量时按基地 ID 排序。 |
| `OpponentStrategyManager` | 按对手和基地跟踪连续可见接触。确认同一对手有两座同时可见的建造场后，保留本局扩张记录。 |
| `BuildingManager` | 读取各建造场的队列，判断建造、待放置与资金状态，并按建造场保存最近一次自动建造请求的确认或失败结果。 |
| `CombatManager` | 按策略的距离和血量阈值评估局部兵力，供防守任务使用。 |
| `EconomyManager` | 汇总资金、现有步兵、队列和剩余费用，计算电力余量，供各任务查询。 |
| `AbilityManager` | 查询快照公开的协议点、协议状态和已知冷却。 |
| `PathManager` | 提供方向步进查询，供旧录制、缺地图时的降级和自定义策略使用。 |
| `TargetingManager` | 按距离从当前可见且有观测身份的敌军中选择候选。盟军观察模式通过 Agent 状态返回 `targetPreview`。 |
| `PlacementManager` | 检查坐标范围和已观测建筑中心的占用冲突，按距离排列候选点。固定开局在提交建造与放置前重新检查位置。 |
| `AttackManager` | 用当前闲置步兵、可见目标、局部交战评估和路径查询生成只读的进攻预览。 |

`onSnapshot` 处理每个新鲜序号，暂停期间也会更新。`onFrame` 运行时通过 `observations` 读取本局查询接口。历史目击只通过 `lastSeen` 查询，参与战术判定的接触与威胁来自当前确认可见数据。演示 Bridge 提供可通行网格，并拒绝进入障碍格的地面移动。原生地形就绪后，默认策略直接提交终点。`CommandExecutor` 在起步时释放指令通道，[MoveTracker](framework/runtime/src/core/move-tracker.ts) 按单位持续跟踪到达与受阻，详见 [SDK 坐标移动](framework/sdk/README.md#坐标移动)。选敌目前用于预览。建筑占地、地形和建造半径由游戏验证。

### 接入策略和任务

Manager 类使用 PascalCase 并以 `Manager` 结尾，文件使用 kebab-case 和 `-manager.ts` 后缀，例如 `SquadManager` 对应 `squad-manager.ts`。注册 ID 使用描述职责的稳定字符串，供候选优先级使用。

外部开发者使用 [SDK v1](framework/sdk/README.md) 编写 Bot。桌面端通过 `--bot` 接收编译后的 JS 入口，CLI 通过位置参数接收入口。两者使用同一套 `externalProfile`，每局创建一个 `BotManager` 和独立子进程，通过 JSON IPC 交换快照、命令结果和候选动作。宿主用本局最新快照重新检查指令，再交给现有仲裁器。每次只运行一个 Bot 决策。暂停、切换指挥模式、手动接管、丢失有效快照或切局时，待处理结果失效。录制文件保留每次实际决策使用的输入，离线回放只调用子进程。

桌面端只运行用户启动的 SDK 机器人。未启动或停止机器人时，运行时保留观测和手动接管记录，任务列表为空。随包的「盟军自动对战」使用 [SDK 示例](framework/examples/allied-baseline/src/bot.ts)。

框架内部开发和回归测试使用的策略在 `framework/runtime/src/strategies/` 下实现 `StrategyProfile.create(matchId)`，将策略加入 `framework/runtime/src/index.ts` 的 `agentProfiles`。策略的 `managers` 列表可以混合内置任务 ID 和每局新建的 `AgentManager` 实例。省略列表时，框架依次装配有相应策略规则的防守、侦察、开局和补员 Manager。最小示例见 [allied-sentry](framework/runtime/src/strategies/allied-sentry/index.ts)。

任务 Manager 在 `onFrame` 中按列表顺序读取同一份快照。单位任务通过 `units.claim(id)` 取得控制权，通过 `units.release(id)` 交还单位，再由 `candidate(frame)` 返回意图。框架核对归属、手动接管和在途命令，将执行失败通知原任务。

策略可用 `actionOrder` 返回候选任务 ID 的优先顺序，默认使用模块列表顺序。调用 `defer` 的任务在异步结果就绪前保留自己的优先级。盟军小队撤退、侦察返程优先于补员，补员优先于普通集结。同一快照至多提交一条自动命令。沿用 `chooseAction` 的策略仍在所有候选就绪后选择。

盟军策略检测到两个或更多己方建造场时，按受威胁基地建立独立防守小队。在多个基地受威胁时，待招募步兵优先归入距离最近的防区。各组独立维护编队、补位和撤退进度。威胁解除时释放该基地的小队和单位认领。同一帧由共享仲裁器发令，撤退优先，同类动作按基地威胁排序。

### 对手判断与进攻预览

同一对手至少两名可见单位在同一己方基地附近持续出现，跨至少三份不同采样时间的快照且满 1.5 秒后，标记为持续施压。两次采样间隔超过 2.5 秒或当前接触消失时重新计时。对手扩张以同一份快照里同一对手的两座可见建造场为证据，确认记录保留至退局。Agent 状态通过 `opponents` 提供证据与当前压力。

持续受压时，盟军策略提高防守优先级，并优先推进已解锁的训练营。已经启用自动补员时，等待精炼厂的预算可先用于补员，训练仍应用现有资金预留。侦察返程和小队撤退沿用紧急优先级。确认敌方扩张且未受持续压力时，盟军策略按常规开局执行。

观察模式通过 Agent 状态的 `attackPlan` 提供进攻预览。预览从防守和侦察之外的闲置步兵中选出至少两名成员，按可见目标附近的兵力及路径给出推进或等待判断。持续压力出现时，预览改为优先防守。进攻预览只读取单位归属和观测。

自动发令使用当前对局的新鲜快照，采样 2.5 秒后等待下一份快照。每个单位任务分别确认动作效果，训练与建造共享生产通道。发送仲裁将实际请求串行化，并优先执行排队的手动操作。暂停后恢复会重新分配防守小队，延续本局开局、补员和侦察进度。过期快照、模式变化和退局会使旧的异步求值失效。退局时清理模块与待确认命令。

### 自动补员

「自动补员」默认关闭，设置按对局保存。启用后，规划器把己方现存和已排队的维和步兵、标枪导弹兵分别计入三名储备目标。从可读的空闲训练营一次只排一名单位，预算扣除已知队列的剩余费用，并预留 500 资金。小队名册在连续两份完整快照中都有空缺时，可以从集结区域附近接纳后备队员。驻载或由玩家手动控制的单位有各自的名册记录。

战术和生产分别核对各自的命令效果，共用一个发送入口。撤退优先。生产回执给出最早可确认的快照序号，实际确认还需在指定训练营看到对应队列项。训练结果未知时暂停自动排产，玩家复核后可重新开启补员。手动操作过的训练营在本局由玩家继续管理。

### 近程侦察

每次请求只执行一圈。已有防守小队保有成员。侦察优先选未分派的盟军警犬，其次选择未分派的维和步兵或标枪兵。有任务的侦察单位不会被补进防守小队。路线以该单位当前坐标为起点，沿三个相隔 100 世界单位的路点巡逻，最后回到起点。任务依据快照确认实际移动。附近出现经确认可见的敌军或血量降至 40% 时提前返回。

防守撤退和侦察返程优先于生产与普通巡逻，各任务独立确认动作效果，共用一个命令发送入口。坐标模式下按路点发令，游戏选择实际路线。快照过期时暂停调度，超出巡逻半径、重试仍受阻或持续丢失单位观测时中止巡逻。手动控制侦察单位或退局时释放其任务。原生地形采集和视野仍需实机验证。

### 盟军固定开局

`BuildOrderManager` 负责步骤选择和停止条件，`BuildingManager` 根据选定建造场的队列和资金生成建造意图。策略可通过 `openingPriority` 从未完成步骤里选择下一项。切换只发生在建造场空闲且没有待确认建造命令时，已排队的步骤优先执行。默认盟军策略常规采用给定顺序，持续受压时优先考虑可用训练营。

在支持建筑操作的盟军单机遭遇战中，玩家选择已展开的建造场，并为发电厂、新兵训练营、矿石精炼厂提供世界坐标。开局按顺序跳过已有建筑，等待空闲队列和足够资金，再提交建造。正在攒开局资金时暂停自动补员。

队列标为「待放置」后提交放置，本步骤在新鲜快照观察到目标附近的同类己方建筑后结束。观测到队列或建筑前，生产命令入口保留待确认请求。建造场被手动接管、游戏拒绝指令或结果超时后，开局计划停止自动发令。坐标校验覆盖有限数值和重复位置，实际占地由游戏验证。

### 实施计划

以下记录早期内置策略的实施顺序和验证情况。后续框架开发以 [V1.0 交接页](docs/v1/README.md) 和[执行清单](docs/v1/plan.md)为准。内置策略已实现的能力仍需分别核对公开 SDK 支持和实机验证。

1. **小队纵向闭环（已实现）。** 在桌面端提供观察、接管和暂停。先选最多三名盟军维和步兵或标枪兵，围绕队长初始位置集结，使用集结坐标与固守姿态。观察模式展示判断和意图。演示从 Bridge 获取回执与模拟单位变化，原生执行使用现有的 Windows 单机操作能力。小队撤回各自的初始位置。
2. **实机能力校准。** 在 Windows Steam TUC 1.12 遭遇战验证移动、姿态和命令确认，测量快照间隔与命令延迟。完成玩家视野和攻击接口验证后，加入自主选敌与进攻。
3. **规则补员（已实现）。** 让训练与小队指挥共用执行器，接入储备目标、资金预留和队列反馈。队员缺席经过完整名册确认后，可以由附近后备队员接替。
4. **基础多任务（已实现）。** 防守、规则补员和单单位近程侦察共用运行时与命令执行器。
5. **盟军固定开局（已实现）。** 验证选址录入、建造、待放置和实际落地之间的状态转换。原生建造、放置与地图可达性仍需 Windows 实机验证。
6. **核心与策略分层（已实现）。** 提取默认盟军策略，将对局调度、任务归属、生产执行、命令仲裁和效果确认保留在核心。通过替代策略验证开局顺序和任务优先级可独立替换。
7. **自主进攻与进阶规划。** 原生快照读取敌方单位对本地玩家的迷雾状态。短暂读不到有效值时最多沿用 400 毫秒内的上次确认状态，过后标为 `unknown`。指定目标攻击使用当前对局的敌方玩家、对象类别和 ID，发令时重新读取可见性。游戏接令和目标掉血分别记录。等观测、命令和对局数据经过实机校准，再引入建造顺序搜索与局部战斗模拟。

Electron 和演示 Bridge 已验证观察、移动与姿态反馈、手动接管、暂停、快照过期和切局。补员演示覆盖从预览、排产确认到新单位完成，达到储备目标后停止加单。侦察演示中，后备步兵经过三个路点后回到起点，防守小队始终保有三名成员。匹配原生接口形态的本地模拟服务验证了 Electron 开局表单和六次建造、放置请求。Agent 回归测试补充验证资金预留、未知回执、名册空缺、遭遇敌军和单位观测丢失。Windows 实机进度见 [V1.0 验证记录](docs/v1/verification.md)。[当前 SDK 示例的运行与测试](apps/README.md#外部示例的小队)

## 构建与变更位置

- Rust workspace 将 CLI、Bridge 和 Game 编译为一个启动器可执行文件。Windows 便携包将 `ra3-agent-launcher.exe` 放在 `resources/launcher/`。[构建和启动](apps/README.md)
- `npm --prefix framework ci` 安装框架工具链，`npm --prefix framework test` 构建 SDK、运行器、示例并运行框架测试。桌面集成测试使用 `npm --prefix apps/desktop run test:agent`。两套构建从同一个契约生成 `contracts/generated/openapi.d.ts`。
- Electron 构建先通过 `openapi-typescript` 生成 TypeScript 类型，再进行类型检查、用 esbuild 打包 JavaScript，并用 Tailwind 编译本地样式。shadcn/ui 组件源码位于 `src/renderer/components/ui/`。接口变更时同步更新契约、Bridge 的 Rust 响应和 Electron 消费端。[桌面构建](apps/desktop/package.json) · [组件配置](apps/desktop/components.json) · [OpenAPI 契约](contracts/openapi.yaml)
- 游戏构建适配和内存解析集中在 `game/src/`，对局标识、快照生命周期和新鲜度集中在 `bridge/src/state.rs`。界面布局、排版和配色由设计规范记录。[设计规范](DESIGN.md)


## 离线工作台

[模板打包](framework/scripts/pack-kit.mjs)从锁定依赖和构建产物生成离线包。[项目生成](framework/scripts/bot-kit.mjs)供 CLI 与桌面主进程共用。桌面构建会先构建框架。首次构建前，在 `framework/` 和 `apps/desktop/` 分别运行 `npm ci`。安装、版本检测、升级与回退都在主进程执行，渲染层通过受限 IPC 传递模板名和项目 ID。文件选择由主进程完成。

[离线场景](framework/runtime/src/bot/scenario.ts)只依赖 SDK 快照、独立 Bot 进程与调度器，不创建 Bridge 客户端。[回放](framework/runtime/src/bot/replay.ts)在 CLI 流式输出，在桌面按文件、帧数和结果大小限制内存。两者消费同一录制格式。实时图形和耗时由 worker 按帧采集，随调度记录传递，过期时由宿主失效处理和视图共同清空。工作台回归在桌面构建后执行 `npm --prefix apps/desktop run test:workbench`。

### 批量离线测试

[场景配置](framework/runtime/src/bot/scenario-config.ts)限制总帧数、事件顺序和地图参数。每个场景由 [runMatch](framework/runtime/src/bot/scenario.ts) 创建新的模拟状态、调度器和 Bot 进程。跳过观测时模拟时钟继续走，下一帧重置事件基线。正常结束须等待清理回执和进程退出，再写入结束记录并启动下一局。原先的双局模拟继续使用相同入口。

[批量 Runner](framework/runtime/src/bot/benchmark.ts)按场景和种子分别运行两份可选的策略，记录进程 RSS 和每帧决策耗时。默认只保存逐局汇总和决策摘要，配置 recordFirst 后另存首轮各场景的 JSONL。运行失败时保留已完成的逐局数据，失败局不计入达标数。参数和复现方法见[回归指南](benchmarks/README.md)。

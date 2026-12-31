# RA3 Agent 项目架构

RA3 Agent 显示红色警戒 3 战况，并在 Windows 上支持通过本地 HTTP 按游戏对象 ID 和世界坐标提交指令。Rust 启动器内置 Bridge，Bridge 管理游戏状态和最新快照。Electron 主进程订阅 Bridge 的 SSE 事件，渲染进程通过 IPC 接收更新。Windows 原生模式为匹配的 Steam TUC 1.12 构建探测对局和本地玩家，采集可识别的单位与资金。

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
        Main -->|增量 IPC| Preload
        Preload -->|window.ra3| Renderer
    end

    Game -->|Windows 只读对局与单位采集| Reader
    Reader -->|原生指令与后台声音控制| Game
    Demo --> Capture
    HTTP -->|127.0.0.1:38133 · SSE| Main
    Main -->|HTTP 查询与操作| HTTP
```

启动器可以独立运行，也可以由 Electron 托管。Bridge 与启动器在同一进程中运行，Game 库通过 Windows API 从外部读取匹配构建的对局状态与单位数据。两个应用通过固定的本地回环地址 `127.0.0.1:38133` 通信。[启动方式](apps/README.md)

## 模块职责

| 模块 | 职责 | 实现 |
| --- | --- | --- |
| `apps/launcher/cli/` | 解析启动模式、调用 Bridge 入口并处理退出信号。 | [CLI 入口](apps/launcher/cli/src/main.rs) |
| `apps/launcher/bridge/` | 轮询游戏观测、维护对局状态和最新快照，并提供 HTTP 服务。 | [Bridge 入口](apps/launcher/bridge/src/lib.rs) · [原生轮询](apps/launcher/bridge/src/native/runtime.rs) · [状态存储](apps/launcher/bridge/src/state.rs) · [HTTP 路由](apps/launcher/bridge/src/api/http.rs) |
| `apps/launcher/game/` | 检测 Windows 游戏进程、校验构建、采集对局数据，并读取和控制当前游戏进程的后台声音。 | [进程访问](apps/launcher/game/src/platform/windows/process.rs) · [对局识别](apps/launcher/game/src/profiles/steam_tuc_112/observation.rs) · [后台声音](apps/launcher/game/src/profiles/steam_tuc_112/sound.rs) |
| `apps/desktop/` | Electron 主进程负责窗口、SSE 订阅和 HTTP 操作，preload 暴露状态订阅与操作 IPC，React 渲染层用 shadcn/ui 展示数据。 | [主进程](apps/desktop/src/main/index.ts) · [HTTP 客户端](framework/runtime/src/bridge-client.ts) · [preload](apps/desktop/src/preload.ts) · [渲染入口](apps/desktop/src/renderer/index.tsx) |
| `framework/` | npm workspace，包含 SDK、Runtime、模型客户端和战局参谋。示例随框架构建。 | [工作区清单](framework/package.json) · [构建脚本](framework/scripts/build.mjs) · [SDK 离线命令](framework/sdk/cli/index.ts) |
| `contracts/` | 定义 HTTP 路由、字段、响应和 Bot 元数据格式。 | [OpenAPI 契约](contracts/openapi.yaml) · [Bot Schema](contracts/bot.schema.json) |
| `game-data/` | 维护三阵营对象、生产关系、单位形态、能力和武器数据。 | [目录与更新方法](game-data/README.md) |

### 游戏目录和脚本边界

[游戏数据清单](game-data/manifest.json)声明源格式、游戏版本、EA XML 提交和资源路径。单位和建筑以模板名关联生产、科技、技能与下令限制。官网与 SDK 共用形态、护甲、武器与弹头数据。桌面和参谋按模板、协议 ID 与词条键取得[中英文名称](game-data/localization/)。见[维护与校验方法](game-data/README.md)。

- **Launcher** 在单文件中[内嵌所需资源](apps/launcher/game/src/catalogs/resources.rs)，包括默认中文和[当前构建的派发参数](game-data/profiles/steam_tuc_112/dispatch.json)。Bridge 监听前，[Game 加载器](apps/launcher/game/src/catalogs/loader.rs)用 Serde 解析需要的字段，校验引用、射程和派发参数，按武器挂载的分类识别潜艇与可指定的水面载具。[进程内只读目录](apps/launcher/game/src/catalogs/mod.rs)提供名称、生产关系、技能等查询。修改内嵌数据需重建 Launcher，原生指令不读取外部数据包。
- **SDK** 构建时[校验各文件的 Schema 和关联](framework/scripts/game-data.mjs)，[整理公开 JSON](framework/scripts/generate-catalog.mjs)，展开单位形态并统一阵营名称。派发参数和图鉴文案不进入公开包。生成的 TypeScript 仅声明模板、生产类型与开局协议。Node SDK 随包带 JSON，Electron、SDK CLI 和单文件 Bot 把 JSON 文本打入自己的包。每个 SDK 实例在初始化时[校验并冻结数据](framework/sdk/src/catalog-source.ts)，[创建只读索引](framework/sdk/src/catalog-index.ts)。Runtime、桌面和参谋通过同一套接口查询。
- **离线复算** 使用宿主目录版本与 Bot 自带目录摘要分别核对。构建时按内容摘要保留 `game-data/generated/<contentHash>.catalog.json`，该目录被 Git 忽略。长期保留的录制需另存对应数据包和 Bot。SDK CLI 可在初始化前显式选择兼容的归档数据，进程运行中不更换。见 [SDK 回放说明](framework/sdk/README.md#catalog-replay)。

目录表示平台认识的对象，实际能力来自每帧快照。Runtime 将快照映射为 SDK 数据，提供步兵、车辆与轰炸机视图，通过 `actors`、`evacuations` 和 `maintenance` 补充本地对象能力。脚本返回提案，宿主复核当前对象、可见性、手动接管和预算，最后由 Bridge 根据当前快照校验命令。[能力矩阵](docs/v1/platform.md)区分已登记、可提交、可确认和待实机项。

[Runtime 命令说明](framework/runtime/src/command-labels.ts)统一生成脚本候选、桌面计划、日志与回放的动作说明。单个单位技能由当前能力和目标种类决定。部署建造场与整组撤出使用专项动作，防止绕过建造条件和成员接管检查。

桌面项目通过 `bot.json` 与 `package.json` 的 `ra3Bot.entry` 声明入口和元数据。桌面端和 SDK CLI 从独立脚本的 RA3Bot 文件头读取元数据，当前要求 Bot API v2。随平台发布的模板由[示例发现脚本](framework/scripts/examples.mjs)读取 `framework/examples/*/bot.json`，支持多文件源码。桌面、建项工具和 Windows 打包读取同一份 `artifacts.json`。普通策略迭代无需修改宿主或重打平台包。

### Rust workspace 与进程生命周期

`apps/launcher/` 是 workspace 根目录。三个成员 `cli`、`bridge` 和 `game` 各自持有清单和源码，共用根目录的 `Cargo.lock`。依赖版本统一写在根清单的 `[workspace.dependencies]`，成员通过 `workspace = true` 继承。Windows 上的编译依赖方向为 `cli → bridge → game`。[workspace 清单](apps/launcher/Cargo.toml)

CLI 通过 Cargo 路径依赖直接调用 Bridge 的 `run`，传入运行模式和退出回调。Bridge 在 Tokio 运行时中启动采集任务和 Axum 服务。独立运行时，Ctrl+C 通知 Bridge 关闭 HTTP 服务并停止采集。[CLI 入口](apps/launcher/cli/src/main.rs) · [Bridge 生命周期](apps/launcher/bridge/src/runtime.rs)

Electron 预加载时读取演示偏好。主进程等待首次连接结果，优先复用现有 Bridge，否则按偏好自动启动。切换模式时先停止机器人和录制，等待旧连接断开、快照清空后再启动新进程。启动和重连均不加载已保存的机器人或授予自动指挥权。创建子进程时指定 `--desktop` 并通过环境变量 `RA3_AGENT_DESKTOP_MODE` 提供模式。托管进程同时监听标准输入，管道关闭就退出。桌面端等待最多 3 秒后再强制终止自己启动的进程。外部启动器只通过 HTTP 连接。[桌面托管](apps/desktop/src/main/bridge-launcher.ts) · [停止流程](apps/desktop/src/main/launcher-process.ts)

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

只有游戏原始回调仍在位时，启动器才安装当前回调。同版本重连时，回调代码与记录中的固定参数须全部匹配才可复用。遇到未知回调时保留原状并拒绝发令。升级或回退启动器须重启游戏。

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

Bridge 在本地回环地址提供状态、快照和操作接口，响应带 `Cache-Control: no-store`。Windows 原生单位、建筑和玩家命令共用一个执行名额，镜头定位独立限为一次一个请求，繁忙时拒绝排队。原生对局按对象 ID 和世界坐标执行指令，不模拟鼠标或键盘。暂不支持的动作明确返回失败。操作期间持续核对游戏与对局身份。[HTTP 路由](apps/launcher/bridge/src/api/http.rs) · [窗口响应检测](apps/launcher/game/src/platform/windows/input.rs)

| 接口 | 响应 |
| --- | --- |
| `GET /v1/events` | 返回 `200 text/event-stream`，推送当前状态和后续变化。见[事件契约](contracts/openapi.yaml)与[客户端合并逻辑](framework/runtime/src/feed-events.ts)。 |
| `GET /v1/status` | 返回 `200`，包含数据来源、构建及兼容状态、对局阶段、快照状态、当前对局 ID、已识别的本地玩家 ID，以及可用的本地玩家金额。 |
| `GET /v1/snapshot` | 有当前对局快照时返回 `200`，响应标明 `fresh` 或 `stale`。暂无可用快照时返回 `503` 和 `reason`，例如 `waiting_for_game`、`capture_unavailable` 或 `not_in_match`。 |
| `GET /v1/map`、`GET /v1/map/{matchId}/preview` | 原生与演示共用按局加载的 `terrain`，高程数据不随 HTTP 快照重复传输。仅原生对局提供预览图。未就绪或不可用时返回 `204`。 |
| `GET /sound`、`PUT /sound` | 读取失焦音频状态，或使用当前 `sessionId` 更新后台声音设置。 |
| `POST /v1/control` | 为当前对局申请、续期、释放或显式接管指挥权。Bridge 在同一把写锁内校验对局与租约。`control_busy` 返回本次冲突的 `conflictId`，只可用于确认接管。 |
| `POST /v1/camera` | 预览功能。按 `matchId` 和 `target: {x, y}` 校验当前单机遭遇战的新鲜快照、地图和坐标。按游戏镜头边界限制中心，读取游戏计算出的视角中心后确认。成功回显请求，无法确认时返回 `command_unconfirmed`。不经过 Bot 指挥、选中或手动接管逻辑。[原生实现](apps/launcher/game/src/profiles/steam_tuc_112/camera.rs) |
| `POST /v1/unit-command` | 按字符串 `unitId` 操作单位。移动支持世界坐标和 100 单位微调，原生绝对移动按本局地形插值高度。攻击与技能核对敌方可见性。另支持姿态、设置目标模式及按乘员 ID 卸载。原生卸载影响整个容器。 |
| `POST /v1/building-command` | 按 `buildingId` 训练、管理队首、建造、放置、维修、出售或升级许可。训练指定 `count` 为 1 或 5。 |
| `POST /v1/player-command` | 原生盟军购买当前可选协议，Demo 释放已选主动协议。 |

[三类命令](apps/README.md#指挥和生产接口)共用 `matchId`、`action` 和 `200 {status, sequence}` 回执。Bridge 在 Demo 写入快照时再次核对租约，`applied` 携带已更新的序号。原生命令按本局快照校验后交给 Game，在模拟线程复核对象归属并提交。原生 `submitted` 携带后续观察的起始序号，游戏内实际效果另行确认。

[实时会话](framework/runtime/src/live-session.ts)处理 Electron 的实时订阅、指挥权和发令队列。Bridge 允许多个本地客户端独立观察。自动指挥和手动操作都必须取得当前对局的[租约](apps/launcher/bridge/src/state/control.rs)，上述三个命令接口要求 `X-RA3-Control` 请求头。声音与镜头独立。租约在最后一次申请或续期的 5 秒后失效，收到有效数据或心跳时检查租约，约每秒续期一次。暂停、退局、切换机器人或退出宿主时主动释放。显式接管必须匹配用户确认时的冲突，旧请求无法接管新持有人。原生发令在排队前和提交前检查指挥权。已提交的操作仍可能生效。

[BridgeClient](framework/runtime/src/bridge-client.ts) 为每个宿主建立一条 `GET /v1/events` 长连接。首连、重新订阅、进入新局或订阅者跟不上时用 `init` 建立完整基线。[发布端](apps/launcher/bridge/src/api/events.rs)从同一次加锁读取状态和共享快照，在锁外计算变化并编码。无订阅者时跳过编码，多个订阅者共享同一条更新。每个订阅者只需记录收到的发布版本。过期定时器与游戏采集独立，退出时主动结束流。

[增量](apps/launcher/bridge/src/api/delta.rs)以 `matchId` 和 `baseSequence` 指定基线。接收端按整条消息更新，先校验再替换本地缓存。只改变采集时间和序号时用 `tick` 推进决策和录制。静默时约每秒发送一次注释心跳，不推进游戏帧。运行时在采样满 2.5 秒后停用该帧，Bridge 在 7 秒后推送过期状态，窗口无响应时可提前失效。

首包超时 1.25 秒，首包后连续 3.5 秒无数据和心跳、流关闭或增量基线错误时，宿主清空快照和地形，释放指挥权，250 毫秒后重新订阅。只有旧启动器明确返回 404 或 405 时才恢复每轮结束后等待 100 毫秒的查询方式。三类命令仍用 HTTP，超时 4.5 秒。

启动器通知地形就绪后，主进程按局读取并缓存 `/v1/map`，成功后通知界面 `mapReady`。视图以数据来源和对局 ID 区分地图，在地形加载后重新计算坐标范围。进入回放、模拟或批量测试时会废弃已排队的实局操作，离线任务结束后也不会补发。

preload 提供 `window.ra3.getFeed()` 读取当前数据，以及 `window.ra3.onFeedChanged()` 订阅后续更新。[桌面推送](apps/desktop/src/main/desktop-updates.ts)将变化按序打包，正常约 200 毫秒一次，最小化时约 1 秒一次。切局、过期、控制模式变化和窗口恢复立即刷新。React 用 `onFeedBatch` 接收[增量 IPC](apps/desktop/src/feed-ipc.ts)，逐帧更新播报和地图记忆，每批显示最后一帧。重载或批次缺失时重新获取基线。机器人、指令和录制独立于显示频率。渲染进程启用沙箱和上下文隔离，并区分启动器断连、已连接但暂无快照，以及有数据但快照已过期等状态。[主进程](apps/desktop/src/main/index.ts) · [preload](apps/desktop/src/preload.ts) · [界面状态](apps/desktop/src/renderer/index.tsx)

## TypeScript Agent

Electron 通过 [LiveSession](framework/runtime/src/live-session.ts) 订阅 Bridge、申请本局指挥权并提交命令。实时对战只通过桌面端运行选定的 [SDK 机器人](framework/sdk/README.md)。桌面的「盟军自动对战」来自 [allied-baseline](framework/examples/allied-baseline/src/bot.ts)，与其他示例使用相同的加载入口。

```mermaid
flowchart LR
    Bridge -->|快照和能力| Session[LiveSession]
    Session --> Runtime[AgentRuntime]
    Runtime --> Host[BotManager]
    Host -->|SDK 快照和命令反馈| Worker[Bot 子进程]
    Worker -->|候选动作| Host
    Host -->|按最新帧复核| Scheduler
    Scheduler -->|指挥模式下获选的动作| Executor[CommandExecutor]
    Executor -->|提交| Gate[CommandGate]
    Manual[桌面手动操作] --> Gate
    Gate --> Bridge
    Executor -->|回执与效果| Host
```

### 对局与机器人生命周期

[AgentRuntime](framework/runtime/src/core/runtime.ts) 按对局保存最新快照序号、手动接管的单位和建筑，以及当前机器人。未启动或停止机器人时仍可观测和手动操作。启动后由 [scriptBotFactory](framework/runtime/src/bot/manager.ts) 为本局创建独立子进程。观察模式只展示决策，取得指挥权后才能发令。

暂停、切换模式、手动接管、快照失效或切局会使未完成的决策失效。同局更换或重启机器人时，宿主保留手动接管记录和待确认命令。退局或切局时结束旧进程，清空本局记录，迟到的决策与回执不会进入下一局。

### 从快照到命令反馈

1. [快照适配器](framework/runtime/src/bot/actions.ts) 将战场、动作能力、在途生产费用和接管状态转换为 SDK 快照。[Worker](framework/runtime/src/bot/worker.ts) 把反馈和观测交给机器人。单位查询、开局、补员、小队等逻辑由 [SDK Manager](framework/sdk/src/manager-pipeline.ts) 和机器人代码组织。
2. [BotManager](framework/runtime/src/bot/manager.ts) 串行执行决策。等待期间若收到新快照，宿主用最新一帧复核目标、预算、能力和接管状态。每次最多接受 128 个候选，新旧快照采样时间相差超过一秒时拒绝该批动作。[Scheduler](framework/runtime/src/bot/scheduler.ts) 记录候选的取舍原因，同一快照至多提交一条自动命令。
3. [CommandExecutor 和 CommandGate](framework/runtime/src/core/command-executor.ts) 分别跟踪单位、生产和协议命令的结果，并串行发送请求。等待中的手动操作优先。需要确认效果时，执行器结合回执和后续快照核对实际对象，例如训练检查指定生产建筑的队列，放置检查目标附近的己方建筑。[MoveTracker](framework/runtime/src/core/move-tracker.ts) 在单位起步后继续跟踪到达与受阻。
4. 录制保留机器人实际接收的输入、仲裁结果和失效原因。[运行时回归](framework/tests/src/runtime.test.ts)覆盖机器人生命周期、接管、命令确认与切局，[桌面回归](apps/desktop/src/main/agent/agent.test.ts)覆盖 Bridge、指挥权与手动操作。

## 构建与变更位置

- Rust workspace 将 CLI、Bridge 和 Game 编译为一个启动器可执行文件。Windows 便携包将 `ra3-agent-launcher.exe` 放在 `resources/launcher/`。[构建和启动](apps/README.md)
- `npm --prefix framework ci` 安装框架工具链，`npm --prefix framework test` 构建 SDK、运行器、示例并运行框架测试。桌面集成测试使用 `npm --prefix apps/desktop run test:agent`。两套构建从同一个契约生成 `contracts/generated/openapi.d.ts`。
- Electron 构建先通过 `openapi-typescript` 生成 TypeScript 类型，再进行类型检查、用 esbuild 打包 JavaScript，并用 Tailwind 编译本地样式。shadcn/ui 组件源码位于 `src/renderer/components/ui/`。接口变更时同步更新契约、Bridge 的 Rust 响应和 Electron 消费端。[桌面构建](apps/desktop/package.json) · [组件配置](apps/desktop/components.json) · [OpenAPI 契约](contracts/openapi.yaml)
- 游戏构建适配和内存解析集中在 `game/src/`，对局标识、快照生命周期和新鲜度集中在 `bridge/src/state.rs`。界面布局、排版和配色由设计规范记录。[设计规范](DESIGN.md)


## 离线工作台

[模板打包](framework/scripts/pack-kit.mjs)从锁定依赖和构建产物生成离线包。[项目生成](framework/scripts/bot-kit.mjs)供 CLI 与桌面主进程共用。桌面构建会先构建框架。首次构建前，在 `framework/` 和 `apps/desktop/` 分别运行 `npm ci`。安装、版本检测、升级与回退都在主进程执行，渲染层通过受限 IPC 传递模板名和项目 ID。文件选择由主进程完成。

`@ra3-agent/sdk` 提供两个独立入口。TypeScript 编译 `sdk/src`，公开 `dist/index.js` 和声明文件。esbuild 单独打包 `sdk/cli` 的 `ra3-bot` 和相邻的 `bot-worker.cjs`，仅引入离线所需的 Runtime 代码。脚本导入 SDK 时不会加载 CLI。`npm test` 另行打包 `tests/src/` 的回归测试，`npm run advisor:eval` 单独构建参谋评测入口。

[离线场景](framework/runtime/src/bot/scenario.ts)只依赖 SDK 快照、独立 Bot 进程与调度器，不创建 Bridge 客户端。[回放](framework/runtime/src/bot/replay.ts)在 CLI 流式输出，在桌面按文件、帧数和结果大小限制内存。两者消费同一录制格式。实时图形和耗时由 worker 按帧采集，随调度记录传递，过期时由宿主失效处理和视图共同清空。工作台回归在桌面构建后执行 `npm --prefix apps/desktop run test:workbench`。

### 批量离线测试

[场景配置](framework/runtime/src/bot/scenario-config.ts)限制总帧数、事件顺序和地图参数。每个场景由 [runMatch](framework/runtime/src/bot/scenario.ts) 创建新的模拟状态、调度器和 Bot 进程。跳过观测时模拟时钟继续走，下一帧重置事件基线。正常结束须等待清理回执和进程退出，再写入结束记录并启动下一局。原先的双局模拟继续使用相同入口。

[批量测试](framework/runtime/src/bot/benchmark.ts)按场景和种子分别运行两份可选的策略，记录进程 RSS 和每帧决策耗时。默认只保存逐局汇总和决策摘要，配置 recordFirst 后另存首轮各场景的 JSONL。运行失败时保留已完成的逐局数据，失败局不计入达标数。参数和复现方法见[回归指南](benchmarks/README.md)。

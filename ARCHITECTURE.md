# RA3 Agent 项目架构

RA3 Agent 是红色警戒 3 的只读战况查看器。Rust 启动器加载 Bridge，Bridge 管理游戏状态和最新快照，通过本地 HTTP 提供查询。Electron 负责轮询接口并展示结果。当前原生模式提供 Windows 游戏进程和构建检测，资金、单位和坐标通过演示模式展示。

## 进程与数据流

```mermaid
flowchart LR
    Game["RA3 游戏进程与可执行文件"]
    Demo["演示数据"]

    subgraph Launcher["Rust 启动器进程"]
        CLI["CLI"]
        Capture["Bridge 采集任务"]
        State["GameState"]
        HTTP["Axum HTTP"]
        CLI -->|加载动态库并调用 C ABI| Capture
        Capture -->|更新| State
        State -->|读取当前状态与快照| HTTP
    end

    subgraph Desktop["Electron 桌面应用"]
        Main["Electron 主进程"]
        Preload["preload"]
        Renderer["渲染进程"]
        Main -->|只读 IPC| Preload
        Preload -->|window.ra3| Renderer
    end

    Game -->|Windows 进程和构建检测| Capture
    Demo --> Capture
    HTTP -->|127.0.0.1:17933 · HTTP JSON| Main
```

启动器和 Electron 分别启动。Bridge 动态库加载在启动器自己的进程中，游戏进程通过 Windows API 从外部检测。两个应用通过固定的本地回环地址 `127.0.0.1:17933` 通信。[启动方式](apps/README.md)

## 模块职责

| 模块 | 职责 | 实现 |
| --- | --- | --- |
| `apps/launcher/cli/` | 解析启动模式，定位同目录的动态库，调用 Bridge 入口并处理退出信号。 | [CLI 入口](apps/launcher/cli/src/main.rs) |
| `apps/launcher/bridge/` | 启动采集任务和 HTTP 服务，维护对局状态与最新快照。 | [Bridge 入口](apps/launcher/bridge/src/lib.rs) · [采集](apps/launcher/bridge/src/game/capture.rs) · [状态存储](apps/launcher/bridge/src/state.rs) · [HTTP 路由](apps/launcher/bridge/src/http.rs) |
| `apps/desktop/` | Electron 主进程负责窗口和 HTTP 轮询，preload 暴露只读 IPC，渲染进程更新界面。 | [主进程](apps/desktop/src/main/index.ts) · [HTTP 客户端](apps/desktop/src/main/bridge-client.ts) · [preload](apps/desktop/src/preload.ts) · [渲染入口](apps/desktop/src/renderer/index.ts) |
| `contracts/` | 以 OpenAPI 3.1 定义 HTTP 路由、字段、响应码和示例。 | [OpenAPI 契约](contracts/openapi.yaml) |

### Rust workspace 与加载边界

`apps/launcher/` 是 workspace 根目录。两个成员 `cli` 和 `bridge` 各自持有清单和源码，共用根目录的 `Cargo.lock`。依赖版本统一写在根清单的 `[workspace.dependencies]`，成员通过 `workspace = true` 继承。[workspace 清单](apps/launcher/Cargo.toml)

CLI 通过 Cargo 路径依赖获得 Bridge 的入口签名、模式常量和符号名。Bridge 同时产出 Rust 库 `rlib` 和动态库 `cdylib`。运行时 CLI 使用 `libloading` 打开可执行文件旁边的动态库，通过 C ABI 调用 `ra3_agent_bridge_run_v1`。Bridge 在 Tokio 运行时中运行采集任务和 Axum 服务。收到 Ctrl+C 时，CLI 通过回调通知 Bridge，Bridge 关闭 HTTP 服务并终止采集任务。[共享 ABI](apps/launcher/bridge/src/abi.rs) · [Bridge 生命周期](apps/launcher/bridge/src/lib.rs)

## 数据来源与状态

| 模式 | 数据来源 | 当前行为 |
| --- | --- | --- |
| `--native`（默认） | Windows 进程列表与游戏可执行文件的 PE 头。 | 每两秒查找 `ra3_1.12.game`。找到进程后返回 `gamePhase: unknown`，并在文件可读时返回构建指纹。真实对局阶段与实时快照采集待实现。其他平台下保持 `waiting_for_game`。 |
| `--demo` | Bridge 内部生成的玩家与单位样本。 | 循环展示菜单、载入、对局和退局。在演示对局中按秒发布样本，随后暂停发布以呈现过期状态。 |

构建指纹由 PE 头中的机器类型、时间戳、映像大小和入口地址组成。原生模式中，识别到 x86 PE32 构建时兼容性仍显示 `unknown`，等待真实采集适配确认。[进程查询](apps/launcher/bridge/src/game/process.rs) · [构建指纹](apps/launcher/bridge/src/game/build_info.rs)

`GameState` 是启动器进程中的共享状态。Bridge 的采集任务写入，HTTP 处理器读取。它保存当前对局及其最后一份快照。每场新对局分配一个 UUID（`matchId`），首份样本的 `sequence` 为 1，后续每发布一份样本递增一次。退出或切换对局时清空旧快照。

快照包含采集时间、玩家资金、己方单位数量，以及单位类型和世界坐标。Bridge 以单调时钟计算新鲜度，样本保留满七秒后标为 `stale`。过期快照依然属于当前对局，可以继续读取并在界面上标记过期。[状态存储](apps/launcher/bridge/src/state.rs)

## HTTP 与 Electron

Bridge 在本地回环地址提供两个只读 JSON 接口，响应带 `Cache-Control: no-store`。HTTP 请求读取共享状态，采集频率由 Bridge 自己控制。[HTTP 路由](apps/launcher/bridge/src/http.rs)

| 接口 | 响应 |
| --- | --- |
| `GET /v1/status` | 返回 `200`，包含数据来源、构建及兼容状态、对局阶段、快照状态和当前对局 ID。 |
| `GET /v1/snapshot` | 有当前对局快照时返回 `200`，响应标明 `fresh` 或 `stale`。暂无可用快照时返回 `503` 和 `reason`，例如 `waiting_for_game`、`capture_unavailable` 或 `not_in_match`。 |

Electron 主进程先读取 `/v1/status`，仅在对局阶段为 `in_match` 时查询 `/v1/snapshot`。每轮结束一秒后发起下一轮，每个请求的超时为 1.25 秒。主进程以 `matchId` 匹配两次响应，避免对局切换时展示另一场的快照。状态请求失败时标记启动器断连，单独的快照请求失败则保留已连接状态。[HTTP 客户端](apps/desktop/src/main/bridge-client.ts)

preload 提供 `window.ra3.getFeed()` 读取当前数据，以及 `window.ra3.onFeedChanged()` 订阅后续更新。渲染器加载本地页面，启用沙箱和上下文隔离，并通过这些方法区分启动器断连、已连接但暂无快照，以及有数据但快照已过期等状态。[主进程](apps/desktop/src/main/index.ts) · [preload](apps/desktop/src/preload.ts) · [界面状态](apps/desktop/src/renderer/index.ts)

## 构建与变更位置

- Rust workspace 一起构建 CLI 和 Bridge，产物输出到同一目标目录。运行时将启动器与同次构建的动态库放在同一目录。[构建和启动](apps/README.md)
- Electron 构建先通过 `openapi-typescript` 从契约生成 TypeScript 类型，再进行类型检查并用 esbuild 打包。Rust 响应结构由 Bridge 定义。接口变更时同步更新契约、Rust 响应和 Electron 消费端。[桌面构建](apps/desktop/package.json) · [类型入口](apps/desktop/src/feed.ts) · [OpenAPI 契约](contracts/openapi.yaml)
- Windows 进程检测和 PE 解析集中在 `bridge/src/game/`，对局标识、快照生命周期和新鲜度集中在 `state.rs`。界面布局、排版和配色由设计规范记录。[游戏检测](apps/launcher/bridge/src/game/mod.rs) · [状态存储](apps/launcher/bridge/src/state.rs) · [设计规范](DESIGN.md)

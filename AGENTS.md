# AGENTS.md

## V1.0 开发交接

- 接续框架开发时先读 [V1.0 交接页](docs/v1/README.md) 的「当前交接」，再按任务编号打开[执行清单](docs/v1/plan.md)。用户有明确的新任务时优先处理，保留未完成任务的恢复位置。
- 推进路线图后，在同一次变更中更新任务状态、验证证据和下一步。缺实机证据的任务保留待验证状态。历史方案、内置策略和 SDK 对外能力的区别见交接页。

## 项目布局

- `framework/` 是 AI 框架的 npm workspace，包含 `sdk/`、`runtime/`、`llm/` 和 `advisor/`，共用 `framework/package-lock.json`。SDK 的离线命令在 `framework/sdk/cli/`，实时对战由 Electron 发起。集成测试在 `framework/tests/src/`，参谋评测在 `framework/advisor/eval/`。Bot 示例在 `framework/examples/`，框架构建和模板打包在 `framework/scripts/`。根目录 `scripts/` 保留跨项目工具。
- `apps/launcher/` 是 Rust workspace，包含 `cli/`、`bridge/` 和 `game/` 三个 crate。CLI 直接调用 Bridge 的 Rust 入口，构建为单个启动器可执行文件。Bridge 轮询 Game、缓存对局数据，并在 `127.0.0.1:38133` 提供状态与游戏操作 HTTP 接口。Windows 进程检测、构建校验和游戏内存读取集中在 Game。依赖版本统一定义在根清单的 `[workspace.dependencies]`。
- `apps/desktop/` 是独立的 Electron 项目，构建时先构建 `framework/`。HTTP 轮询放在主进程，渲染进程通过 preload 暴露的 IPC 获取数据并提交操作。
- Bridge 内部按 `api/`、`commands/`、`native/`、`demo/` 与 `state.rs` 分工。Game 的公开模型在 `model/`，Windows 平台访问在 `platform/windows/`，具体构建实现集中于 `profiles/steam_tuc_112/`，`session.rs` 负责组合与对外接口。
- `contracts/` 保存接口契约。`openapi.yaml` 定义 HTTP 接口，`bot.schema.json` 定义 Bot 元数据。修改接口字段或响应时，同步更新契约、Rust 响应和 Electron 调用。桌面构建会从契约生成 TypeScript 类型。
- `game-data/manifest.json` 声明游戏数据版本和资源路径。`catalog/` 按领域保存定义和 XML 快照，`localization/` 保存游戏名称与图鉴文案，`profiles/` 保存原生派发参数。更新方法见[游戏数据说明](game-data/README.md)。提交源数据，构建生成的回放数据包留在忽略目录 `game-data/generated/`。

## 开发约定

- 游戏检测和对局采集由本项目独立实现，使用平台 API 和从目标游戏验证的构建信息。
- 区分启动器未连接、游戏未就绪和快照已过期。退出或切换对局时清空旧快照。
- 涉及界面设计或视觉调整时使用项目的 Impeccable skill，并检查实际渲染效果。[Impeccable SKILL.md](.agents/skills/impeccable/SKILL.md)
- 提交依赖变更时保留 `Cargo.lock` 和 `package-lock.json`。将构建产物和生成的类型留在各自的忽略目录。

## 设计约定

- Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

## 验证

首次构建或锁文件更新后，从仓库根目录运行 `npm --prefix framework ci` 和 `npm --prefix apps/desktop ci`。框架脚本的相对路径从 `framework/` 解析。框架测试和桌面构建会写入同一份生成类型，依次执行。

```sh
cargo fmt --check --all --manifest-path apps/launcher/Cargo.toml
cargo check --locked --manifest-path apps/launcher/Cargo.toml --workspace
npm --prefix framework run format:check
npm --prefix framework test
npm --prefix apps/desktop run build
```

涉及状态或快照展示时，用 `--demo` 验证菜单、对局、快照过期和退局。原生模式需要 Windows 实机验证。验证结果应区分演示、目标编译检查和真实游戏测试。

# RA3 Agent 首版

Rust 启动器加载同目录的 Bridge 动态库，在 `127.0.0.1:17933` 提供只读 HTTP。Electron 展示连接状态、游戏构建、资金和己方单位坐标。接口契约见 [OpenAPI](../contracts/openapi.yaml)。

## 跑演示

需要 Rust、Node.js 22.12 或更高版本和 npm。在仓库根目录构建并启动 Bridge。

```sh
cargo build --manifest-path apps/launcher/Cargo.toml --workspace
./apps/launcher/target/debug/ra3-agent-launcher --demo
```

Windows PowerShell 使用 `& .\apps\launcher\target\debug\ra3-agent-launcher.exe --demo` 启动。启动器和 Bridge 动态库来自同一次构建，放在同一目录。

另开一个终端，在仓库根目录构建并启动 Electron。

```sh
npm --prefix apps/desktop ci
npm --prefix apps/desktop run build
npm --prefix apps/desktop start
```

演示循环依次经过菜单、载入、对局、快照过期，再返回菜单。启动后也可以用 curl 检查接口。

```sh
curl -i http://127.0.0.1:17933/v1/status
curl -i http://127.0.0.1:17933/v1/snapshot
```

## Windows 原生检测

在 Windows 上启动红色警戒 3，再运行 RA3 Agent Launcher。默认模式等同于 `--native`。

```powershell
& .\apps\launcher\target\debug\ra3-agent-launcher.exe --native
```

原生模式查找 Windows 上的 `ra3_1.12.game`，并识别可执行文件的构建指纹。对局探测仅启用于指纹和 SHA-256 均匹配的 1.12 零售构建。探测通过后，`/v1/status` 返回 `in_match`、`matchId` 和 `localPlayerId`。找到归属明确的资金对象时，状态接口附带 `localPlayerCredits`，Electron 会显示金额。单位坐标仍待接入，进局后的 `/v1/snapshot` 会报告 `capture_unavailable`。

在 Windows 游戏中从菜单依次进入单机遭遇战、退出、重开，观察 `/v1/status`。进局时应返回本地玩家 ID，退局后应清空该 ID，重开后应出现新的 `matchId`。资金读取目前依赖匹配构建的 Money 类型信息和本地玩家数据，读取路径仍需用游戏实机核对。

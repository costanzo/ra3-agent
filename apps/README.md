# RA3 Agent 首版

Rust 启动器加载同目录的 Bridge 动态库，在 `127.0.0.1:17833` 提供只读 HTTP。Electron 展示连接状态、游戏构建、资金和己方单位坐标。接口契约见 [OpenAPI](../contracts/openapi.yaml)。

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
curl -i http://127.0.0.1:17833/v1/status
curl -i http://127.0.0.1:17833/v1/snapshot
```

## Windows 原生检测

在 Windows 上启动红色警戒 3，再运行 RA3 Agent Launcher。默认模式等同于 `--native`。

```powershell
& .\apps\launcher\target\debug\ra3-agent-launcher.exe --native
```

原生模式通过 Windows API 查找 `ra3_1.12.game`，从可执行文件的 PE 头生成构建指纹。启动器在自己的进程中加载 Rust Bridge。检测到进程后，`/v1/status` 返回构建指纹（文件可读时）和未知对局阶段。真实对局采集仍待实现，此时 `/v1/snapshot` 返回 `503` 和 `capture_unavailable`。资金和单位坐标目前可通过 `--demo` 查看。

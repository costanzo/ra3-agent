# 验证方法与交接记录

[当前交接](README.md) · [任务清单](plan.md) · [SDK 使用指南](../../packages/sdk/README.md)

## 选择验证范围

| 变更 | 最少应保留的证据 |
| --- | --- |
| 文档和审计 | 对照源码和契约，检查相对链接、编号、交接状态与差异 |
| SDK、Runtime、Runner、示例 | 框架测试、桌面 Agent 回归、旧 Bot 编译或运行、新增用例和对应录制场景 |
| Rust、HTTP、跨层模型 | Rust 格式、检查、测试，两个 TypeScript 构建，演示样本和受影响的实机观测 |
| Electron、地图、状态展示 | 桌面构建和 Agent 测试，实际窗口检查。涉及状态时覆盖菜单、入局、过期、恢复和退局 |
| 原生操作、完整对局 | Windows 实机记录。注明游戏版本、场景、预期、发令、回执和可观测效果。只读快照、模拟服务与离线回放分别标注 |

## 自动化与构建

在仓库根目录使用 PowerShell。需要 Rust、Node.js 22.12+ 和 npm。初次检出或锁文件更新后分别执行 `npm.cmd ci` 和 `npm.cmd --prefix apps/desktop ci`。根目录和桌面构建会写同一份生成类型，依次执行。

```powershell
cargo fmt --check --all --manifest-path apps/launcher/Cargo.toml
cargo check --locked --manifest-path apps/launcher/Cargo.toml --workspace
cargo test --locked --manifest-path apps/launcher/Cargo.toml --workspace
npm.cmd test
npm.cmd --prefix apps/desktop run test:agent
npm.cmd --prefix apps/desktop run build
git diff --check
```

根目录 `npm test` 会生成契约类型、构建 SDK、Runner 和示例并运行框架测试。当前 [构建脚本](../../scripts/build.mjs) 显式打包 [runner.test.ts](../../apps/bot-runner/src/runner.test.ts)，拆分测试文件时确保新文件也会执行。桌面测试入口为 [agent.test.ts](../../apps/desktop/src/main/agent/agent.test.ts)。编译通过不能替代行为验证。

## 演示与离线回放

先确认本地 38133 端口的服务来源，避免影响已运行的对局。构建后在两个终端分别启动演示 Bridge 与 Electron。

```powershell
cargo build --locked --manifest-path apps/launcher/Cargo.toml --workspace
& .\apps\launcher\target\debug\ra3-agent-launcher.exe --demo
```

```powershell
npm.cmd --prefix apps/desktop start
```

1. 检查断开、菜单、等待快照、进入对局、快照过期与退局。过期不调度，退出和换局清空旧数据，恢复后只展示新鲜状态。
2. 在「机器人管理」明确选择外部示例。验证仅观察不发令、切换控制重新决策、手动接管优先、暂停不发令、重载回到观察。检查迟到结果、脚本错误和恢复。
3. 需要录制时，在独立的演示会话使用下列命令。录制时等待出现有效快照，用 Ctrl+C 停止再执行回放。文件名每次新建。不要同时运行两个控制宿主。

```powershell
$bot = 'examples/allied-baseline/dist/bot.cjs'
$file = Join-Path $env:TEMP ("ra3-" + [guid]::NewGuid() + ".jsonl")
node apps/bot-runner/dist/cli.cjs $bot --record $file
node apps/bot-runner/dist/cli.cjs $bot --replay $file
```

回放检查相同输入的事件顺序、动作及原因，排除耗时等非确定性字段。当前录制保存 Bot 输入和历史回执，不能模拟新策略对游戏的实际影响。需要长期复用的样本应最小化并移除本机信息，放入受版本控制的测试目录。临时文件和被忽略的构建产物不能作为唯一交接证据。

## Windows 原生与里程碑验收

按 [Windows 启动说明](../../apps/README.md) 使用同次构建的 Launcher 和 Bridge。选择匹配的 Steam TUC 1.12 单机测试局。先读 `/v1/status` 和 `/v1/snapshot`，核对来源、版本、阵营、对局 ID、新鲜度和能力。读到快照只证明采集。涉及发令时确认当前是允许自动控制的测试局。

| 场景 | 必须核对 |
| --- | --- |
| 观测 | 己方、队友、敌人可见性、中立建筑、完整性、坐标和游戏实际显示一致。缺失值保留未知 |
| 操作 | 关联每轮的快照序号、候选、提交、回执和后续观测。分别记录入队、产出、建筑落地。保留被拒绝、超时和无法确认的情况 |
| 故障 | 在可控环境重现过期、断开、重载、人工接管、未知回执和切局。验证无重复发令、旧状态污染或意外恢复控制 |
| 完整对局 | 记录开局、持续生产、任务切换、对战、终局证据和清理。注明卡住、崩溃、失联、手动干预和异常指令。记录决策耗时分布、超时数与内存变化，分开统计自然胜负和异常中断 |

### 单局记录模板

| 日期 / 任务 / 候选版本 | 地图 / 出生位 / 对手 / 难度 | Bot 入口与配置 | 关键帧或证据路径 | 结果 / 耗时 / 干预 | 缺陷与复测 |
| --- | --- | --- | --- | --- | --- |
| 待 R01 确定矩阵 | — | — | — | 未验证 | — |

<a id="evidence"></a>
## 验证记录

每次按任务编号追加。写明代码基线或改动文件、环境、运行命令或测试名称、结果、未验证项与复现步骤。失败记录保留，修复后追加复测结果。跨局记录较多时拆到独立文档并在这里链接。

| 日期 / 任务 | 基线与环境 | 验证与结果 | 未验证或后续 |
| --- | --- | --- | --- |
| 2026-12-12 · W01 | `d2b5fa0`，Windows，Node 22.13.0，npm 10.9.2 | 源码与契约比对见[字段表](world-data.md)。上列 Rust 格式、检查和 30 项测试通过，Runner 9 项、桌面 Agent 55 项测试通过，Electron 构建通过 | 仅作开发基线。未启动演示、Electron 窗口或实机，未验证新 World API。下一项 W02 |

### 未完成任务交接模板

```text
日期与任务编号：
状态和工作分支或基线：
已改文件与做出的取舍：
已执行验证和可复查证据：
剩余步骤、失败复现或阻塞解除条件：
下一项编号和打开的第一个文件：
```

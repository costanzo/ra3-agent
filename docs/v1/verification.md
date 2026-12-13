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

根目录 `npm test` 会生成契约类型、构建 SDK、Runner 和示例并运行框架测试。当前 [构建脚本](../../scripts/build.mjs) 显式打包 [runner.test.ts](../../apps/bot-runner/src/runner.test.ts)、[world.test.ts](../../apps/bot-runner/src/world.test.ts)、[events.test.ts](../../apps/bot-runner/src/events.test.ts) 和 [scheduler.test.ts](../../apps/bot-runner/src/scheduler.test.ts)，拆分测试文件时确保新文件也会执行。桌面测试入口为 [agent.test.ts](../../apps/desktop/src/main/agent/agent.test.ts)。编译通过不能替代行为验证。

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
| 2026-12-12 · W02–W06 | `e7f58f9` 之上的 World v1 变更，Windows | 上列格式、编译、构建通过。Rust 30 项、框架 17 项、桌面 Agent 55 项测试通过。新增 [World 回归](../../apps/bot-runner/src/world.test.ts) 覆盖两类输入、控制 ID、可见性、完整性、查询边界与旧录制 | 未提供无可靠数据来源的 idle、游戏时间等查询 |
| 2026-12-12 · W03–W05 原生只读 | Steam TUC 1.12，本地玩家 2，快照序号 21353 | 从同一份 HTTP 数据执行 readFrame → snapshotForBot → createWorld，按归属逐一核对。己方 5 个单位、13 座建筑、3 个可用单位，队友 3 有 35 个单位、17 座建筑，可见敌方单位 2 个 | 未向游戏发令，不能作为 A06 操作验证 |
| 2026-12-12 · W07 演示与回放 | 本机已有原生服务，另用临时构建将演示 Bridge 绑定到 39133。独立 Electron 配置，观察模式，测试入口只允许 GET | 外部 allied-baseline 加测试记录，经过菜单、载入、对局、过期、退局、再入局。两局 248 帧的己方单位数、队友分组及单位建筑数、可见敌方单位数、中立建筑数和候选动作与 CLI 回放逐帧相符 | 无控制模式验证。复查方法见下方 |
| 2026-12-12 · W07 独立包 | 仓库外新建 custom-manager 项目 | 五个示例均构建通过。新项目用打包的 SDK、Runner 离线安装，模板和 [World 指南](../../packages/sdk/README.md#world-v1-查询) 的示例均通过独立 tsc，Runner 回放输出 248 帧 | 下一项 M01 |

### 2026-12-12 · M01–M06

代码基线为 `b506a18`。Windows 环境，按上方命令验证 Rust 格式、检查、30 项测试、框架 29 项测试、桌面 Agent 55 项测试和 Electron 构建，均通过。没有变更 HTTP 契约或 Rust 采集逻辑。

| 项目 | 验证依据与结果 |
| --- | --- |
| M01–M03 | [差分测试](../../apps/bot-runner/src/events.test.ts) 覆盖首帧、重复、乱序、重置、切局、换主、驻留、ID 复用、名单不完整、可见性、取消建造和电力变化。[映射测试](../../apps/bot-runner/src/world.test.ts) 核对演示训练完成标记不会从原生 ID 推断 |
| M04 | [宿主测试](../../apps/bot-runner/src/runner.test.ts) 核对暂停、断开、过期、切局、停止和重载。worker 与 CLI 用例检查异步顺序、超时、异常、尾部回执、显式退局和录制结束的区别 |
| M05–M06 | 依赖排序、重复 ID、缺依赖、环、失败隔离、逆序清理和只清理一次通过。CLI 回放同一目标仍可见但生命值降到零时，替换后的 EnemyManager 不再触发固守。仓库外创建 custom-manager 并离线安装 SDK 和 Runner，模板与指南示例均独立编译和回放成功 |
| Electron 观察与 CLI 回放 | 独立演示服务绑定 39133，Electron 使用临时配置，测试入口限 GET。经历菜单、载入、观察、过期、退局及再次入局。初测从序号 29 跳到 31，逐帧重建基线会漏报电力变化。改为比较 2500 毫秒内的新鲜端点，显式失效仍重置。复测两局共 248 帧，事件、Manager 更新状态、双方单位数及候选一致。缺电和恢复各一次，两次训练完成，首次退局均收到结果 unknown |
| 原生只读 | Steam TUC 1.12 单机，连续获取 12 份快照，经 readFrame、snapshotForBot、WorldDiffer 和 Manager 更新，1 份基线、8 份连续帧、3 份短时合帧。两次敌方出现、两次失去观测，未误报阵亡。未在实机发令，建造状态转换仅由合成样本验证，实际落地仍待 B06 |

复查两端一致性时沿用下方 W07 的方法，改用 custom-manager，记录每帧的 `onEvent` 顺序、`onFrame` 中的 `changes.state` 和单位统计。用带 `resetEvents`、`match_end` 的测试录制另验中断和终局，文件尾不等同于自然终局。

### W07 复查方法

1. 用演示 Bridge 和独立的 Electron 用户目录，在外部 allied-baseline 上临时扩展 `onStep`。每次记录 `snapshot`、`results`、`createWorld` 返回的上述分组统计及父类返回的候选动作。仅观察时回执为空数组。用 `context.log` 同时输出分组供界面核对。
2. 从「机器人管理」加载编译后的入口，确认观察模式有日志和候选。等待一次过期及下局首帧，按 JSONL 每帧保存一行。回放时关闭记录写入，避免覆盖输入。
3. 用同一入口执行 `--replay`，按输入顺序对比分组及候选动作，排除耗时。自动化最小复现为 [world.test.ts](../../apps/bot-runner/src/world.test.ts) 中的外部 worker 及 CLI 新旧录制测试。

<a id="a06"></a>
### 2026-12-12 · A01–A06 · V0.1 基础控制通过

基于 `42c91e3`，Windows。按上方命令通过 Rust 格式、检查、30 项测试、框架 39 项测试、桌面 Agent 55 项测试及 Electron 构建。五个外部示例构建通过。未改 Rust、HTTP 契约或桌面界面。下述结果来自公开 SDK 的外部 Bot，不计入同名内置策略的验证。

| 任务 | 证据与复查方法 |
| --- | --- |
| A01–A02 | [调度测试](../../apps/bot-runner/src/scheduler.test.ts) 覆盖旧数组和 compose 顺序、同一指令择优、到期边界、异步取消、预留排除自身、余额临界值与在途保护。每轮最多 128 个候选，每份快照最多一条自动指令 |
| A03 | 三个同级任务按注册顺序轮转。防守、侦察、补员优先级设为 100、70、0，连续竞争 100 轮，首轮防守获选，任意连续 13 轮都选到三者。固定 N 个互不重复且持续合格的任务与对象组合，每组合每轮一项，等待上界和例外见[调度指南](../../packages/sdk/README.md#任务与指令调度) |
| A04 | 测试临时未发送最多两次重试、拒绝、部分发送、迟到确认、重复回执与 3500 毫秒观测超时。未确认的单位和共享生产通道跨重载受保护，换局清空。观察模式零发令 |
| A05 | 自动化覆盖改变耗时仍一致、修改策略能发现差异、决策失效不发令、旧录制兼容。仓库外用 `npm.cmd run create:bot -- <新目录> allied-baseline` 创建项目，离线安装打包的 SDK 与 Runner，模板和指南中的 PatrolBot 分别通过独立 tsc 检查。打包 Runner 回放结果见下文 |

#### 外部 allied-baseline 演示与回放

1. 本机 38133 为原生服务，临时演示构建只改监听端口至 39133。用共用 Runtime 加载[编译后的外部示例](../../examples/allied-baseline/src/bot.ts)，仅连接演示服务。初测未触发防守与补员，改为示例专用的防守半径 700、目标 6 名维和步兵和 4 名标枪兵，训练后保留 500 资金。新增警犬按需训练，测试核对名单不完整、已有及在训时不重复申请。
2. 先观察再控制，首次侦察移动确认后接管 `starting-9`。四种任务均曾获选，33 次提交全部确认，提交帧无重复，接管后未再向该单位发令。复查可在演示环境用 `externalProfile` 记录 JSONL，在确认回调后调用 `agent.takeOver`，按 `sequence`、任务 ID 和对象 ID 核对。
3. 初测发现模式切换和接管时有两个输入没有调度结果。加入 `discarded` 行后复测 110 个输入，108 个有效帧的 `matchesRecording` 全为 true，序号 2 和 17 分别在切换模式和接管时失效。用同一入口执行上文的 `--replay`，只比较候选和按历史可用性重算的调度，排除耗时和失效帧。
4. Electron 使用独立用户目录，测试入口只允许 GET 并指向演示端口。通过 `window.ra3.getAgentStatus()` 核对观察模式下第 2 帧的 `bot.trace`，四种任务均出现且仅 defense 获选。经历菜单、加载、新鲜快照、过期、退局、再入局，新局第 3 帧记录与新对局 ID 一致。图形化逐帧分析留给 D03。

#### Windows 实机验收

Steam TUC 1.12 盟军单机遭遇战，对局 `1351b1f6-c915-48c5-a021-aae84a38f365`，本地玩家 2。按本局授权用受限外部 Bot 调用 `propose`，经 Runtime、CommandExecutor 和 Bridge 按顺序各执行一次。没有在实机运行四任务自动指挥。下表耗时均从提交起算，提交回执与观测确认分开统计。

| 操作 | 提交帧 | 提交回执 | 确认帧 / 耗时 | 观测结果 |
| --- | --- | --- | --- | --- |
| 维和步兵 1330 向右移动 100 世界单位 | 6762 | 49 ms | 6772 / 941 ms | 达到移动确认阈值。后续 X 从 2770.44 变为 2870 |
| 同一单位固守 | 6772 | 27 ms | 6773 / 103 ms | 姿态变为 `hold_ground` |
| 空闲训练营 1313 训练一名维和步兵 | 6773 | 60 ms | 6774 / 104 ms | 成本 200，确认仅表示入队。后续只读快照另见新增维和步兵 1736 |

帧 6761–6776 共 15 个采样，14 个间隔的中位数为 100.5 ms，范围 93–199 ms，期间跳过序号 6765。本局三项授权已用完，后续实机发令需另行确认对局与范围。下一项为 [B01](plan.md#building)。

#### 2026-12-13 · A05 失效原因复测

若在 worker 开始计算前切换模式或接管单位，首版录制只写「决策已失效」。现保留首次失效的原因，自动化覆盖暂停及立即接管。重新运行上述隔离演示，仍为 33 次提交全部确认。110 个输入中，独立 Runner 回放 108 帧一致，其余两帧明确记录为序号 2「运行模式已切换」和序号 18「单位已接管」。Rust 30 项、框架 39 项、桌面 Agent 55 项及各项构建复测通过。未追加实机操作。

### 未完成任务交接模板

```text
日期与任务编号：
状态和工作分支或基线：
已改文件与做出的取舍：
已执行验证和可复查证据：
剩余步骤、失败复现或阻塞解除条件：
下一项编号和打开的第一个文件：
```

# RA3 Agent

[项目官网](https://www.ra3agent.com/) · [v0.1.3 内测下载](https://github.com/costanzo/ra3-agent/releases/tag/v0.1.3) · [开发者指南](docs/v1/developer.md) · [SDK 参考](framework/sdk/README.md) · [独立项目与离线回放](benchmarks/README.md)

红色警戒 3 单机遭遇战的 TypeScript Bot 开发框架。Rust Bridge 提供战场观测和游戏操作，SDK 提供离线模拟、回放和批量测试命令。实时运行 Bot 时，在 Electron 桌面端预览决策、启停指挥和录制对局。

参与框架开发请从 [V1.0 里程碑与当前进度](docs/v1/README.md) 开始。这里记录了下一项任务、[分步开发清单](docs/v1/plan.md)和[验证方法](docs/v1/verification.md)。

试用界面请打开 [Web 原型站](design/README.md)。首次运行 `npm --prefix design ci`，然后用 `npm --prefix design run dev` 在浏览器里配置机器人、模拟对战和回放，或从「原型库」切换评审方案。无需游戏、Rust 或 Electron。

## 快速开始

需要 Rust、Node.js 22.12 或更高版本，以及 npm。以下命令从仓库根目录执行。框架和桌面端各自安装依赖，桌面端构建时会先构建框架。

```sh
cargo build --locked --manifest-path apps/launcher/Cargo.toml --workspace
npm --prefix framework ci
npm --prefix apps/desktop ci
npm --prefix apps/desktop run build
npm --prefix apps/desktop start
```

打开桌面端后，应用会自动准备对局。Windows 首次使用时等待游戏启动，其他平台仅支持演示。无需游戏即可试用，在「设置 → 游戏」打开「演示模式」即可。桌面端会记住选择。回到「对战中心」点「准备对战」加载所选机器人，默认选中「盟军自动对战」。

「开局自动指挥」默认勾选，应用会记住选择。想先看机器人决策，可以在准备前取消勾选，入局后按需点「启用自动指挥」。在「指挥中心」选组并拟定手动指令，确认前请核对接管范围。可在「战场数据」查看双方单位和建筑，在「运行日志」核对指令回执。在 Windows 上点底栏「结束演示」即可切回实机。切换模式会停止机器人和录制。自定义机器人仅运行可信项目，已保存的选择不会在打开应用时自行启动。

以上操作也适用于 [v0.1.3 便携包](docs/v1/v0.1.3.md)。下载 `RA3-Agent.zip`，按 `SHA256SUMS` 核对文件。升级前请完全退出游戏、旧版桌面端和启动器，完整解压到新目录后运行 `RA3-Agent.exe`。自定义机器人请先查看 [Bot API v2 升级说明](docs/v1/developer.md#升级与回退)。旧版启动步骤见 [v0.1.2](docs/v1/v0.1.2.md)、[v0.1.1](docs/v1/v0.1.1.md) 和 [v0.1.0](docs/v1/v0.1.0.md)。

演示可在本地查看菜单、对局和快照过期。Windows 原生模式支持匹配的 Steam TUC 1.12 构建，可读取本地玩家的单位数量和世界坐标。识别到本地资金对象时同时显示金额。[Windows 启动说明](apps/README.md)

## 在 macOS 离线开发

只做离线模拟和回放时可跳过 Rust 构建及 Launcher 启动。按上面的 Electron 步骤启动桌面端，在「机器人 → 新建项目」选择「盟军自动对战」(`allied-baseline`)，指定一个新目录。安装依赖后进入「批量测试 → 离线模拟两局」，保存新 JSONL 文件并逐帧检查结果。详见[工作台指南](apps/README.md#workbench)。

### 批量测试

只运行框架时，执行 `npm --prefix framework ci` 和 `npm --prefix framework run build` 即可。框架 npm 脚本中的相对路径从 `framework/` 解析，例如 `../benchmarks/` 指向仓库根目录下的场景。报告目录必须是新路径。

```sh
npm --prefix framework run bench -- --benchmark ../benchmarks/smoke.json --report ../artifacts/smoke
npm --prefix framework run bench -- --benchmark ../benchmarks/stress.json --report ../artifacts/stress
npm --prefix framework run pack:offline -- ../artifacts/allied-baseline.tar.gz
```

[离线回归指南](benchmarks/README.md)说明场景配置、长局内存采样、失败复现和两版 Bot 对比。[独立项目交付](docs/v1/release.md)说明压缩包的校验、安装、回退和实机验收范围。

## 让 AI 编程助手写 Bot

用 [ra3-bot Skill](skills/ra3-bot/SKILL.md) 把战术需求变成可编译、可回放的 TypeScript 脚本。当前源码创建的独立项目已附带轻量版。在项目里让助手读取 `.agents/skills/ra3-bot/SKILL.md` 即可开始。

> 使用 ra3-bot。改造这个盟军 Bot，有兵营后优先补齐 3 名标枪和 5 名维和，保留 600 资金。敌人进入基地 280 范围时优先召回最近的维和。离线验证资金不足和玩家接管的情况。

要在空目录从零建项，在本仓库装好依赖后运行 `npm --prefix framework run pack:skill`。将生成的 `artifacts/skills/ra3-bot/` 整个目录[安装到 Codex、Claude Code 或其他 Harness](docs/v1/developer.md#bot-skill)。完整版包含项目模板、SDK、TypeScript 和离线测试材料。接收方只需 Node.js 22.12+ 与 npm，开发时无需游戏或源码仓库。再次打包请指定新的输出父目录，例如 `npm --prefix framework run pack:skill -- ../artifacts/next`。

## 编写第一个 Bot

在仓库根目录执行以下 PowerShell 命令，创建并离线测试一个独立项目。目标目录需要尚未存在。

```powershell
npm.cmd --prefix framework ci
npm.cmd --prefix framework run create:bot -- ../../my-ra3-bot hello-bot
Set-Location ../my-ra3-bot
npm.cmd install --offline
npm.cmd run check
npm.cmd test
```

`npm run check` 检查类型，`npm test` 编译并离线模拟两局。默认模拟从空基地开始，按双矿运营目标评分，单兵教学会显示 `goal_missed`。要验证移动行为，在桌面端开启「设置 → 游戏 → 演示模式」，导入项目后观察单位。

在新项目的 [`bot.json`](framework/sdk/README.md#机器人元数据与单文件分发) 里填写名称、版本和策略说明。保留生成的 `id`，方便后续识别同一机器人的不同版本。在项目目录运行 `npm run bundle` 即可分享 `dist/bot.cjs`。桌面端直接读取脚本里的信息，文件改名后仍显示原来的名称和版本。

在 Electron 的「对战中心」选择「单兵移动教学」即可使用 `hello-bot`。要使用自己的目录，在「机器人」中点「导入项目」，可在应用内安装依赖、构建并观察。

要先看移动预览，请取消勾选「开局自动指挥」。启用自动指挥后，`hello-bot` 会让一名可用的盟军维和步兵前往相对起点 X + 100、Y + 50 的固定位置，进入目标范围后再固守。缺少坐标移动能力时兼容向右步进。也可在「单位 → 操作」输入目标 X、Y，点击「移动到」手动接管。查看 [坐标移动](framework/sdk/README.md#坐标移动) 了解起步确认、到达和受阻。每局只使用一个宿主控制 Bot。

在 `onStep(snapshot)` 中使用 [`createWorld(snapshot)`](framework/sdk/README.md#world-v1-查询) 可查询玩家、单位和建筑，按距离筛选可用对象。通过 [ActionManager](framework/sdk/README.md#任务与指令调度) 可组合行为、设置优先级和预留资金，并查看候选获选或跳过的原因。更多示例、桌面录制与命令行回放、动作接口及限制见 [Bot SDK v1 指南](framework/sdk/README.md)。

在「对战中心」选「盟军自动对战」，勾选「开局自动指挥」并点「准备对战」。请配套更新启动器和脚本。**精炼厂由 Bot 自动选址、生产和放置**，第二座和补建也使用同一流程。无限岛双矿的[实机短测](docs/v1/verification.md#dock02-auto)已验证两辆矿车停靠、返矿和资金增长。

盟军示例可原地展开基地车、[选址开局](framework/sdk/README.md#地图与自动建造)，按[运营规则](framework/sdk/README.md#经济与持续生产)补电、扩张和补员。用 [SquadManager 与小队策略](framework/sdk/README.md#小队与策略)分别管理防守、突击和侦察，可替换路线、目标选择或整套行为。

另一个独立模板 [allied-infantry-rush](framework/examples/allied-infantry-rush/src/bot.ts) 用 10000 初始资金只建两座兵营，先派警犬侦察，再分四波推进。在「对战中心」选「盟军双兵营快攻」，或在「机器人」新建同名项目。停止 Bot 后，在「批量测试」选择「双兵营快攻 · 2 局」[离线检查出兵与推进](benchmarks/README.md#rush)。对简单电脑的实机胜率待测。

对战中心还提供[双营空地快攻](docs/strategies/allied-air-rush.md)和[盟军装甲推进](docs/strategies/allied-armored-push.md)。装甲推进从单兵营和首矿起步，速出重工，双矿后升二级许可，集结守护者、激流、步兵战车和步兵。使用配套启动器与桌面端，或新建 `allied-armored-push` 项目编辑战术。

## 代码格式

在仓库根目录执行 `npm --prefix framework ci` 安装锁定版本的 Prettier。Rust 使用工具链自带的 rustfmt，缺少时运行 `rustup component add rustfmt`。

| 命令 | 作用 |
| --- | --- |
| `cargo fmt --all --manifest-path apps/launcher/Cargo.toml` | 格式化启动器的三个 crate |
| `cargo fmt --check --all --manifest-path apps/launcher/Cargo.toml` | 检查 Rust 格式 |
| `npm --prefix framework run format` | 应用与框架共用 [Prettier 配置](framework/.prettierrc.json)，跳过生成文件和构建产物 |
| `npm --prefix framework run format:check` | 检查 TypeScript 和 TSX 格式 |

## 项目目录

| 目录 | 内容 |
| --- | --- |
| `apps/launcher/` | Rust workspace，包含启动器 `cli/`、本地 HTTP 服务 `bridge/` 和游戏接入库 `game/` |
| `apps/desktop/` | Electron、React 和 shadcn/ui 界面 |
| `apps/site/` | Astro 项目站和红色警戒 3 三阵营单位图鉴，[本地运行与部署说明](apps/site/README.md) |
| `framework/` | AI 框架的 [npm workspace](framework/package.json)，统一构建、测试及打包 |
| `framework/tests/` | 框架与示例的自动化测试 |
| `framework/runtime/` | 实时对局与离线测试的调度和仲裁、桌面端的 Bridge 客户端与命令执行确认 |
| `framework/sdk/` | Bot 公共类型、行为、路径查询和离线测试命令 `ra3-bot` |
| `framework/llm/`、`framework/advisor/` | 模型客户端和战局参谋 |
| `framework/examples/` | TypeScript 项目模板和桌面内置机器人 |
| `framework/scripts/` | 框架构建、Bot 项目创建和离线打包 |
| `scripts/` | 跨项目演示验证、Windows 打包和发布工具 |
| `contracts/` | [OpenAPI 3.1 契约](contracts/openapi.yaml)和 [Bot 元数据规范](contracts/bot.schema.json) |
| `game-data/` | Launcher、SDK 和官网共用的[游戏数据](game-data/README.md)，包括单位、建筑、生产关系与武器 |

## 致谢

RA3 Agent 在设计游戏接入、战场快照和本地 HTTP 接口时，借鉴了 Ra3-Copilot 的架构与公开文档。RA3 Agent 可独立构建和运行。[Ra3-Copilot 项目](https://github.com/ProbiusOfficial/Ra3-Copilot)

# RA3 Agent V1.0 开发交接

目标是让第三方开发者只依赖公开 TypeScript SDK 编写 AI 玩家，能从 Electron 创建、运行、调试项目，也能独立运行和离线复盘。以外部示例 `examples/allied-baseline` 在 Windows Steam TUC 1.12 盟军单机遭遇战的表现检验框架。

## 当前交接

| 项目 | 内容 |
| --- | --- |
| 界面原型 | 2026-12-20 [UI06 指挥中心离线验证通过](verification.md#ui06)。从 [工作台](../../design/README.md) 的对战中心模拟入局，试用地图选组、参谋拟令、战场数据和运行日志。下一步评审指挥流程，再定移植范围。[UI05 工作台](verification.md#ui05)和 UI04 原型库均保留，UI02、UI03 仍待实机验证 |
| 战场地图 | 2026-12-19 [UI03 敌方建筑记忆](verification.md#ui03)桌面回放和隔离演示通过。独立预览包 `artifacts/map-visibility-01/RA3-Agent.zip` 基于 HOME01，仅更新地图渲染。下一次实机从侦察前启动，核对撤离后空心方框、重见和拆除后的原址清理。保留 UI02 及其他任务恢复位置 |
| 编程助手 | 2026-12-19 [SKILL01 离线验证通过](verification.md#skill01)。[ra3-bot](../../skills/ra3-bot/SKILL.md) 轻量版随新项目分发。完整版 `artifacts/skill-01/ra3-bot.zip` 可从零建项。Codex 和 Claude Code 已识别，下一步按[安装说明](developer.md#bot-skill)在目标 DeepSeek Harness 版本核对发现路径。原有预览包和内测附件未改 |
| 用户目录 | 2026-12-19 [HOME01](verification.md#home01) 已通过。开发版和打包版按[用户目录说明](../../apps/README.md#home)共用 `~/.ra3-agent`。独立预览包 `artifacts/home-01/RA3-Agent.zip` 基于 `aa3379c`，内置 RUSH08。首次正常启动时自动迁移原配置，建议先关闭旧版。其他任务仍按下方恢复位置推进 |
| 最近更新 | 2026-12-19。[V1.2 多模型战局参谋](advisor.md)新建配置默认使用 Responses API，保留已有 Chat Completions 与 Anthropic Messages 配置。[LLM08 回环、桌面和隔离演示通过](verification.md#llm08)。更新包位于 `artifacts/advisor-v1.2-responses/RA3-Agent.zip`，原预览包和内测附件未变 |
| 参谋下一步 | [LLM04](plan.md#advisor) 待用已授权的模型端点做真实对照和盲评。[LLM07](verification.md#llm07) 待用户 Windows 实机验证。在「设置 → 战局参谋 → 添加模型」核对 Responses 地址并填写模型 ID 和密钥，也可先选「仅本地提醒」。记录版本、时延、证据时效和切局表现，保留 RUSH07、UI02 与内测发布恢复位置 |
| 快攻进度 | 2026-12-19。[双兵营快攻](../../examples/allied-infantry-rush/src/bot.ts)在 [RUSH08 指定攻击](verification.md#rush08)基础上增加 [RUSH09 威胁排序与集火](verification.md#rush09)。快攻 51 项离线通过。新版单文件为 `artifacts/rush-09/allied-infantry-rush.cjs`，RUSH08 预览包仍内置旧版 |
| 桌面入口 | 2026-12-19 [UI01](verification.md#ui01) 桌面与演示通过。Windows 预览包已移除默认菜单栏。在「对局」点「准备对战」，进入观察后再启用自动指挥。[UI02](plan.md#battle-ui) 待下一次获授权的实机对局核对，v0.1.0 附件未变 |
| 快攻下一步 | 用户自行按[运行说明](../../apps/README.md#双兵营快攻)导入 RUSH09 单文件，在无限岛核对混合敌群中的集火、转火、实际开火与目标掉血。继续检查 RUSH04 攻塔、RUSH05 受击反应、RUSH06 清理电站和自然结算、RUSH07 矿车折返时的避让时机、移动确认和战损。记录版本摘要、出生点和升阳指挥官。[RUSH02](plan.md#rush) 初版负，[RUSH03](verification.md#rush03) 射程版 1 胜 0 负，同版十局还差 9 局。恢复时用该版归档，复查移动超时和延迟收盾 |
| 内测基线 | 2026-12-18。**首个内测版本为 [v0.1.0](https://github.com/costanzo/ra3-agent/tree/v0.1.0)**。开发里程碑 V1.0 本地验收 47/47。[修复版双包](verification.md#rc-recovery) `b817bbd` 通过[正式实机 9/9](verification.md#r05-b817bbd)、[R05 双项专项](verification.md#r05-slope)和[发布目录复验](verification.md#pub01) |
| 自动采矿 | 23 座精炼厂全部自动落地。18 座开局矿场各完成至少两轮，5 座补建厂中 3 座观察到返矿和增收，累计返厂 921 次。[Pool Party](r05-b817bbd-pool.md)、[Canals of Carnage](r05-b817bbd-canals.md)、[无限岛](r05-b817bbd-infinity.md)各三局自然结算，盟军九负 |
| 最后两项 | 同一电厂订单三次被拒后，间隔 1092 ms 换址落地并清队列。训练拒绝后另一座训练营实际入队并出兵。两项均在专项 Bot 上验证，394/394 帧回放一致，未计入九局 |
| 发布准备 | [PUB01](release.md#pub01) 和 [PUB02](verification.md#pub02) 完成。仅使用 `artifacts/releases/v0.1.0/` 下的五个附件。见[内测说明](v0.1.0.md)和[版本清单](v0.1.0.json)。Windows 组件未经代码签名，SDK 和 Runner 均为 0.1.0 |
| 发布恢复 | 用户在 GitHub [手动创建内测 Release](release.md#pub02)，选择已有标签 `v0.1.0` 并勾选 Pre-release。发布说明与工具在 main，标签指向实机验收过的 `b817bbd`。本次没有创建 Release 或草稿 |
| 其他复核项 | [长图撤退、姿态重复提议与移动超时](r05-b817bbd-canals.md#commands) · [四人图重复访问空位](r05-b817bbd-pool.md#换址与训练复核) · [原生操作缺口](plan.md#dock) · [旧版九局](verification.md#r03-matrix) |
| 实机恢复 | 历史 R05 专项和本次两局快攻均已结束。`artifacts/rush-03-native-01/events.jsonl` 末条为 `STOPPED`，宿主、Bot、录制、Launcher 和本地监听已停止，保留游戏。新一局由用户确认并手动开局 |
| 验证 | [双矿短测](verification.md#dock02-auto) · [完整局和补建](verification.md#dock03-auto) · [双包摘要及旧录制单帧差异](verification.md#rc-auto) · [接口迁移](../../apps/README.md#指挥和生产接口) |

## 无上下文时如何接手

1. 读根目录 [AGENTS.md](../../AGENTS.md)。在仓库根目录检查 `git status --short --branch` 和 `git log -5 --oneline`，保留已有工作。上表中的基线用于定位历史，无需切换分支或回退。
2. 在[执行清单](plan.md)搜索下一项编号，核对前置任务、源码、测试和[验证记录](verification.md)。如果实现领先于文档，先复核验收条件并补证据，避免重写。
3. 默认按清单顺序推进。每次选择一项可独立验收的任务，在清单标为进行中。缺实机或外部条件时记录具体缺口，继续不依赖它的工作，保留原任务编号。
4. 在同一变更里更新三处。清单勾选任务或写明剩余子步骤，在验证记录追加结果，在上表覆盖当前进度、下一编号和第一步。未完成时留下文件、已通过和仍失败的用例、复现方式及恢复条件。无需依赖聊天记录。
5. 里程碑只有在对应验收行和证据都齐全时才能通过。新增工作使用新编号，保留已有编号。范围或优先级调整需记录日期、原因和受影响的验收项。

## 里程碑

版本号表示官方示例和框架联合验收的节点。当前 npm 包为 `0.1.0`，`Bot.apiVersion` 为 `1`，两者独立于里程碑编号。下表给出验收目标，实际进度只在[执行清单](plan.md)维护。

| 节点 | 验收任务 | 开发者可验证的结果 |
| --- | --- | --- |
| V0.1 基础控制 | [A06](plan.md#actions) | 公开 SDK 可组合警戒、侦察、补员与防守，能解释指令选择，手动接管有效 |
| V0.2 自动开局 | [B06](plan.md#building) | 已展开的盟军建造场能自主完成发电厂、训练营和精炼厂的选址、建造、放置与确认 |
| V0.3 持续运营 | [P05](plan.md#production) | 预算、供电、扩张和持续生产可协同运行，资源不足后能恢复 |
| V0.4 小队协作 | [S05](plan.md#squads) | 可分配、集结、调度和补充多个小队，协调防守、侦察与进攻 |
| V0.5 完整对局 | [S06](plan.md#squads) | 同一外部 Bot 在一张地图从开局运行至自然终局，正确结束并清理状态 |
| V1.0 开发平台 | [R01–R05](plan.md#release) | 第三方开发流程通过，官方示例在多张地图稳定完成对局，版本、文档和验证证据可复查 |

**V1.0 验收口径**。按 [R01 九局矩阵](release.md#九局矩阵)完成三图各连续三局。记录地图、出生位、对手、难度和实际胜负。Bot 自主完成选址、生产和放置，包括精炼厂扩张与补建。胜负均可，每局须有实际运营和对战证据。

首版保证上述盟军场景，其他阵营的观测与现有功能继续回归。全阵营自动运营、在线对战、机器学习、锦标赛平台、建造顺序搜索和局部战斗模拟留作后续扩展。

## 已有实现与边界

| 入口 | 已有能力与后续工作 |
| --- | --- |
| [Launcher](../../apps/launcher/) · [OpenAPI](../../contracts/openapi.yaml) | Rust 采集与本地 HTTP 服务。区分断开、未入局、等待快照、过期和切局。接口变更同步 Rust、契约、Runtime、Electron 和测试 |
| [Runtime](../../packages/runtime/src/core/) · [内置 Manager](../../packages/runtime/src/core/managers/) | 已有观测、任务、开局、威胁、寻路、仲裁和确认。先复用或提取纯逻辑，宿主保留控制权和最终校验 |
| [SDK](../../packages/sdk/README.md) · [外部 Bot 宿主](../../packages/runtime/src/bot/) | 已有 Snapshot、Bot、Behavior、compose、地图与资源查询、自动建造和基础动作。保留旧脚本及录制兼容，新增能力通过公开入口提供。跨进程仅传可序列化数据 |
| [内置策略](../../packages/runtime/src/strategies/allied-baseline/) · [外部示例](../../examples/allied-baseline/src/bot.ts) | 同名但入口不同。前者可访问内部管理器，后者在原生盟军开局后管理供电、扩张、持续生产及防守、侦察和固守。以外部示例为里程碑验收对象，禁止从内部路径导入 |
| [Runner](../../apps/bot-runner/src/cli.ts) · [项目模板](../../scripts/create-bot.mjs) | 已有外部项目生成、录制、离线回放、[双局模拟](../../packages/sdk/README.md#offline)与[批量测试](../../benchmarks/README.md)。回放重算决策，历史反馈不会随新动作改变 |
| [Electron](../../apps/desktop/src/renderer/components/bot-manager.tsx) · [运行说明](../../apps/README.md) | 已有图形化创建、导入、构建、版本管理、运行、决策及地图调试、录制与逐帧对比 |

架构背景见 [ARCHITECTURE.md](../../ARCHITECTURE.md)。用户文档说明当前可用功能，路线图里的 API 名称均为拟议设计，交付后才写入 SDK 使用指南。

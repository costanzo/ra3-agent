# RA3 Agent V1.0 开发交接

目标是让第三方开发者只依赖公开 TypeScript SDK 编写 AI 玩家，能从 Electron 创建、运行、调试项目，也能独立运行和离线复盘。以外部示例 `examples/allied-baseline` 在 Windows Steam TUC 1.12 盟军单机遭遇战的表现检验框架。

## 当前交接

| 项目 | 内容 |
| --- | --- |
| 最近更新 | 2026-12-15。用户选择[精炼厂手动放置](verification.md#dock02-manual)，先交付、稍后实测。新版 `allied-baseline` 在实机中生产精炼厂，玩家吸附放置，Bot 确认后继续。便携包、离线回归与 Demo 已验证。全自动停靠问题仍未解决 |
| 当前阶段 | **44/47 项**。R03 的 `5ef4b67` 仅有[无限岛首局](verification.md#r03-5ef4b67)自然结算 1/9，双矿专项未通过。专项对照均不计入矩阵。工作区尚未冻结新候选 |
| 下一项 | [DOCK02](plan.md#dock) 手动交接待用户安排实测。暂停全自动放置排查，保留[接口缺口](verification.md#dock02-commands)与[重播限制](verification.md#dock02-replay)。不再改写或试播对照重播。API01 其他原生能力仍待回归 |
| 第一个操作 | 用户决定开始短测时，先读[测试范围](verification.md#dock02-manual)和 [Bot 源码](../../examples/allied-baseline/src/bot.ts)，准备并离线验证专用受限脚本。便携包内为完整策略，会训练和调度，不能直接用于限额短测 |
| 实机恢复 | 先重启游戏，另行确认新局授权。手动交接短测不计入 DOCK03 或 R03。全自动路径修复后再冻结候选和两份包，复跑受影响项及[九局矩阵](release.md#九局矩阵)，不同候选局数不累计 |
| 验证 | [本轮对照](verification.md#dock01) · [接口迁移](../../apps/README.md#指挥和生产接口) · [旧候选摘要](verification.md#move07) |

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

**V1.0 验收口径**。按 [R01 九局矩阵](release.md#九局矩阵)对三张不同布局的官方地图分别连续完成三局。记录地图、出生位、对手、难度和实际胜负。开始对局与授权可由玩家完成，随后由 Bot 自主操作。胜负均可，每局须有实际运营和对战证据。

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

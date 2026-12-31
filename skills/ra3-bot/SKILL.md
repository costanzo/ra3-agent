---
name: ra3-bot
description: "为 RA3 Agent（红色警戒 3 / Red Alert 3 单机遭遇战）编写、修改和调试 TypeScript Bot、盟军开局与小队策略。适用于 @ra3-agent/sdk、bot.json 元数据、单文件打包、离线模拟和 JSONL 决策回放。"
---

# RA3 Bot 脚本开发

用公开 SDK 编写外部 Bot。自定义补员和生产策略见[生产指南](references/production.md)。战局参谋只提供建议，地图脚本和 MOD 另有工具链。

## 找到可运行的起点

文中 `<skill>` 是**本文件所在目录**，替换成实际路径。命令在用户工作目录执行。在 Windows PowerShell 中统一用 `npm.cmd` 替换 `npm`，避免 `npm.ps1` 丢失 `--` 后的命令行参数。只运行可信项目，Bot 子进程有本机权限。

- 已有 Bot 先读 `package.json`、项目根的 `bot.json`（如有）、`src/bot.ts` 及相关模块，保留用户策略和版本。框架内的示例在 `framework/examples/<模板>/`。
- 新建时按下表选模板。完整离线 Skill 有 `assets/kit/artifacts.json`，可从空工作区执行 `node "<skill>/scripts/create.mjs" ./my-bot allied-baseline`。在框架仓库也可用 `npm --prefix framework run create:bot -- ../my-bot allied-baseline`。两者都要指定尚不存在的目录，随后进入新项目。
- 只有轻量 Skill 时，可用桌面「机器人 → 新建项目」、解压官方离线项目，或从 [RA3 Agent 源码](https://github.com/costanzo/ra3-agent)安装根依赖后建项。缺少 SDK 时说明缺的包或项目，避免凭空生成依赖版本。
- 需要 Node.js 22.12+ 与 npm。标准项目已有 `vendor/`，首次安装执行 `npm install --offline --no-audit --no-fund`，有锁文件且需要干净安装时用 `npm ci --offline --no-audit --no-fund`。优先复用已安装依赖。

| 用户目标 | 建议起点 |
| --- | --- |
| 单兵移动、到位固守 | `hello-bot` |
| 基地遇袭、警戒 | `sentry-bot` |
| 已有兵营，按预算补兵 | `production-bot` |
| 可见敌军筛选、替换查询模块 | `custom-manager` |
| 从基地车或建造场开始运营、扩张、调度 | `allied-baseline` |
| 双兵营、累计订单、侦察和分波进攻 | `allied-infantry-rush`，保留多文件结构 |
| 机场、轰炸机与协议选择 | `allied-air-rush` |
| 重工、许可和装甲编队 | `allied-armored-push` |
| 无限岛双矿、矿车展开哨站、建船坞、舰队护航、两栖绕后和空援 | `allied-joint-offensive` |

新版本按模板清单发现示例。脚本作者只需在自己项目的 `src/` 下开发，可拆分多个模块。用 `gameObject` 和 `gameCatalog` 查静态目录，使用当帧的 `createWorld(frame)` 对象构造动作。遇到未开放的能力时先核对 SDK 版本、当前控制权、科技前置和队列，根据观测降级。新增原生操作属于平台开发，单独说明缺失的接口。

阿波罗从 `world.self.units.ofType('AlliedFighterAircraft').available` 取，用 `canAttack` 和 `attack` 选择当前可见的空中目标。旧 `frame.aircraft` 仅含维和轰炸机。三阵营海陆基地车展开用 `unit.deploy()`。升阳核心先用 `coreFor(buildingType)` 反查，再用建造场训练，到位后 `unit.deployCore()`。按 `building.productionOption(type)?.requirements` 查前置，按 `building.productionQueue` 查进度。队列控制和主动协议激活仅在演示模式可用。驻军和乘员从 `world.self.units.filter(u => u.contained)` 中取，`passenger.evacuate()` 会撤出整组，需检查同车或同建筑所有成员的后续状态。

## 维护机器人信息

新项目在根目录的 `bot.json` 维护展示信息，按本地 `bot.schema.json` 校验。沿用生成的 `id`，同一机器人改名或升级时保持不变。填写 `name`、`description` 和策略版本 `version`，策略改变时同步描述。按需维护 `faction`、`tags`、`author`、`homepage`，避免沿用模板作者。当前必须声明 `apiVersion: 2`。保留 `package.json` 的 `ra3Bot.entry` 和构建步骤，确保导出脚本带有有效的 RA3Bot 文件头。

构建会把信息写入入口的 `RA3Bot` 文件头。不要手改编译产物。用户需要可分享的单文件时，按[打包验证](references/testing.md#单文件打包)交付 `dist/bot.cjs`。

## 把战术写成决策

先从需求提取**触发条件、可用对象、动作、停止或恢复条件**。例如“基地附近有敌人就回防”需要确定防区、参战兵种、手动接管时的行为、威胁解除后是否恢复原任务。沿用项目已有参数，说明自行选定的阈值。先做可触发的一条规则，再与已有任务组合。

1. 只从 `@ra3-agent/sdk` 公共入口及项目自身模块导入。对照本项目 `node_modules/@ra3-agent/sdk/dist/index.d.ts` 和它导出的声明。相同的 `0.1.0` 也有不同构建，旧包可能没有武器切换或原生指定攻击。不要用类型断言伪造能力。
2. 默认导出 `extends Bot` 的类。每局新实例，跨帧计划放在实例字段。`onStep(frame: Snapshot)` 返回 `Action`、候选数组或不返回。每轮最多 128 个候选，每份快照最多提交一条。避免在帧内做网络请求，用 `frame.capturedAt` 和 `sequence` 保持可回放。
3. `frame.units` 用可用单位的 `id`。`createWorld(frame).self.units.available` 用 `control.id`。尊重手动接管，仅用当前可见目标。缺失值保留未知。按需求读[移动、防守与编队](references/tactics.md)或[开局、经济与调度](references/production.md)。
4. `observe` 和 `control` 共用实例。观察时照常给预览，执行进度只凭回执或新观测更新。把 `onCommandResult` 转交原计划。训练等命令的 `submitted` 等待后续证据，原生攻击、技能、出售仅报告提交，`unknown` 防止重复，`rejected` 重评，`skipped` 查原因。`confirmed` 可能仅指入队、起步或接令。

## 验证并交付

执行 `npm run build`。从[离线验证](references/testing.md)选能触发目标的场景，检查具体候选和至少一个应等待或降级的情况。只跑空基地模拟常常测不到单兵、警戒或补员逻辑。将改动文件、关键参数、可复现的命令、观察到的结果和未覆盖条件交给用户。SDK 命令仅用于离线测试。实时观察、指挥和录制在 Electron 桌面端进行，实机指挥需要用户明确要求。

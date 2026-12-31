# 离线验证与排错

在独立 Bot 项目根目录运行。`<skill>` 换成正在使用的 Skill 目录。Windows PowerShell 用 `npm.cmd` 替换以下所有 `npm`，例如 `npm.cmd --silent run replay -- cases.jsonl`。先读项目清单确认测试脚本。当前模板用 SDK 自带的 `ra3-bot` 做离线测试。`npm run check` 检查类型，`npm test` 编译后模拟两局。回放和批量测试使用 `dist/bot.js`，修改源码后先执行 `npm run build`。录制文件和报告目录使用新路径。

## 单文件打包

新建的独立项目用 `npm run build` 生成本地入口 `dist/bot.js`。它仍依赖项目里的 SDK 和其他模块。交付单文件时，确认 `package.json` 提供 `bundle`，再运行以下命令。第二条只读文件头，核对 `id`、名称、描述和版本与 `bot.json` 一致。

```sh
npm run bundle
node --input-type=module -e "import { readScriptMetadata } from './vendor/bot-metadata.mjs'; console.log(await readScriptMetadata('dist/bot.cjs'))"
```

将 `dist/bot.cjs` 单独复制到项目外的新目录，使用下文的回放摘要脚本，传入复制后的脚本路径和合适的录制，核对实际决策。若文件头校验失败，检查打包流程是否保留文件头。旧项目没有 `bundle` 时，可向新模板迁移源码及自定义依赖，并保留原机器人标识。框架仓库则用根目录的 `npm --prefix framework run build` 生成 `framework/examples/<模板>/dist/bot.cjs`。

## 单兵、威胁和补员

```sh
node "<skill>/scripts/probe.mjs" cases.jsonl
npm --silent run replay -- cases.jsonl
```

[生成器](../scripts/probe.mjs)写出六个独立的单帧对局。每行回放结果读取 `matchId` 和 `actions`。下表是两篇参考中的示例预期，按实际需求改断言。

| matchId | 条件 | Guard | Reserves |
| --- | --- | --- | --- |
| quiet | 1 名可用维和、空兵营、资金 2000 | 等待 | 训练标枪 |
| threat | 可见敌军距基地 250 | `set_stance` 设为 `hold_ground`，`unitId` 为 `actor` | 训练标枪 |
| manual | 同上，但玩家接管维和 | 等待 | 训练标枪 |
| low | 资金 199 | 等待 | 等待 |
| busy | 兵营已有订单 | 等待 | 等待 |
| unknown | 资金与队列未知 | 等待 | 等待 |

可修改新生成的 JSONL 来构造阈值两侧、缺少基地、低血量等场景。换场景时同步修改 `units` 与 `observedUnits`、`enemies` 与可见敌方观测、经济汇总和队列。验证多帧状态时保持相同 `matchId`，增加 `sequence` 和 `capturedAt`，在后续行 `results` 给出对应回执。合成帧只有输入，不能证明宿主已选中或执行动作。

## 开局、跨局与故障

```sh
npm exec --offline -- ra3-bot dist/bot.js --simulate normal.jsonl
npm exec --offline -- ra3-bot dist/bot.js --simulate faults.jsonl --faults
node "<skill>/scripts/replay.mjs" normal.jsonl
```

- 普通模拟从已展开的建造场、3500 资金、无兵无兵营开始。两局各 100 帧，`goal_met` 要求至少两座精炼厂和五个单位。检查两局的总结和实际行动。退出码 0 也可能 `goal_missed`。仅守卫、仅补员和快攻不适合这个评分。
- 故障模式第一局跳帧、可能收到 `unknown`，结尾 `interrupted`，第二局重建。检查没有重复花钱、旧目标或跨局状态残留。
- 批量测试用 `npm run benchmark -- "<skill>/assets/kit/infantry-rush.json" --report rush-results`。该专项目标为 10000 资金、两兵营、1 犬、20 维和、16 标枪，全部抵达目标附近。调整波次或兵量后另设断言。常规运营换用 `smoke.json`。仅完整离线 Skill 自带这两个文件，框架和独立离线包也可查 `benchmarks/`。比较两版可追加 `--compare ../old/dist/bot.js`。
- 框架仓库示例用 `npm --prefix framework run build`，然后 `node framework/sdk/dist/cli.cjs framework/examples/sentry-bot/dist/bot.cjs --replay cases.jsonl`，按需替换模板名和参数。

## 查首次分歧

标准独立项目用[回放摘要](../scripts/replay.mjs)逐行处理长录制。`node "<skill>/scripts/replay.mjs" 录制.jsonl` 默认跑 `dist/bot.js`，可追加编译入口路径。`matched` 和 `changed` 统计可比帧，失效帧计入 `unscored`。每帧必须配有 `arbitration` 或 `discarded`，切局前必须有明确的对局边界。`proposals` 统计本次候选，`feedback` 来自历史回执。命令成功只说明回放完成，先看是否真正有候选、可比帧和分歧。

保留原 JSONL。用 `firstChange` 的 `matchId` 和 `sequence` 定位首次分歧。需要明细时用 `npm --silent run replay -- 录制.jsonl`，对照 `actions`、`recordedCandidates`、`feedback` 和 `logs`。新策略沿用原始输入与历史反馈，改变后续局势需要重新模拟或另开对局。

实时观察、指挥和对局录制只在 Electron 桌面端进行。在「机器人」导入项目，去「对战中心」取消勾选「开局自动指挥」后准备对战。排错时先区分启动器未连、未入局、快照过期和仅观察。查 `bot.trace.candidates` 的 `selected`、`reason` 和 `bot.feedback`，区分无提案、被跳过、已提交与已确认。离线、桌面演示和 Windows Steam TUC 1.12 盟军单机实测分开报告，模拟不验证实机战损、采矿路径或胜负。

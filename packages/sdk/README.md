# RA3 Bot SDK v1

在独立目录编写 TypeScript Bot，使用 Node.js 22.12 或更高版本。运行器启动的子进程拥有当前用户的本机权限，只加载自己编写或信任的代码。

## 创建与启动

在 RA3 Agent 仓库根目录运行。创建命令会构建当前源码，把 SDK 和运行器的 npm 包放入新项目的 `vendor/`，并生成项目清单、TypeScript 配置和 `src/bot.ts`。整个项目可以复制到其他目录。

```powershell
npm ci
npm.cmd run create:bot -- ../my-ra3-bot hello-bot
cd ../my-ra3-bot
npm install
npm run dev
```

在另一个终端启动 RA3 Agent Launcher，使用 `--demo` 体验演示，或使用 `--native` 连接 Windows Steam TUC 1.12 单机遭遇战。运行器会等待第一份有效的对局快照。修改代码后按 Ctrl+C 停止，再运行 `npm run dev`。

| 模板名 | 可以学到什么 |
| --- | --- |
| `hello-bot`（默认） | 收到移动确认后再固守 |
| `sentry-bot` | 组合基地防守与步兵警戒，按顺序选择动作 |
| `production-bot` | 统计已有和在训步兵，预留 500 资金 |
| `custom-manager` | 将自己的附近单位查询和决策写成独立模块 |
| `allied-baseline` | 按基地位置生成侦察路线，组合防守、补员、侦察和固守 |

也可在仓库根目录执行 `npm run build` 后直接运行示例，例如 `node apps/bot-runner/dist/cli.cjs examples/sentry-bot/dist/bot.cjs`。

## 在 Electron 中运行

在「对局概览」打开「机器人管理」。点「导入项目」选择含 `package.json` 的目录。项目需要提供 `scripts.build`，默认入口为 `dist/bot.js`、`dist/bot.cjs` 或 `dist/bot.mjs`，也可以通过 `package.json` 的 `ra3Bot.entry` 或 `main` 指定项目内的 JavaScript 文件。若已有编译产物，点「选择脚本」直接导入。

初次运行项目时可点击「安装依赖」，再点「构建并观察」。编译日志和 Bot 的 `context.log()` 输出在「运行日志」中。点击「重新加载」可应用代码改动，也可勾选「文件变更时重新加载」。每次加载都会回到观察模式，自动指挥由玩家在当前对局中开启。应用会保存最近选择的项目和重载设置。

## 编写决策

默认导出一个继承 `Bot` 的类。每局创建新实例。回调可以同步执行，也可以返回 Promise。

```ts
import { Bot, type Action, type Snapshot } from '@ra3-agent/sdk';

export default class MyBot extends Bot {
  onStep(world: Snapshot): Action[] {
    return world.units
      .filter(unit => unit.available && unit.stance === 'guard')
      .map(unit => ({ type: 'hold_ground', unitId: unit.id }));
  }
}
```

| 回调 | 时机 |
| --- | --- |
| `onStart({ matchId, log })` | 第一份有效决策输入前调用，保存 `log` 可供后续输出 |
| `onStep(world)` | 返回一个动作、有优先顺序的动作数组或空值 `undefined` |
| `onCommandResult(result)` | 下次决策前接收上一批状态变化，按 `id` 关联同一条指令 |
| `onEnd()` | 正常退局或关闭时调用，子进程有 500 毫秒清理时间 |

观察模式下 `world.mode` 为 `observe`。框架只展示候选动作，切到 `control` 后重新决策。两种模式共用本局 Bot 实例。需要实际执行才推进的状态应依据确认结果或新观测更新。暂停期间停止决策，重启指挥后继续使用本局实例。子进程异常、超时或动作格式错误时，桌面端暂停并显示错误。修复入口后在桌面端选择「重新加载」，或重新启动命令行运行器。

## 观测与动作

| 字段 | 说明 |
| --- | --- |
| `matchId`、`sequence`、`capturedAt` | 当前对局、快照序号和 Unix 毫秒时间 |
| `units` | 已识别且具有控制句柄的盟军维和步兵、标枪导弹兵与警犬。检查 `available` 后提出动作 |
| `observedUnits`、`enemies`、`buildings` | 观测对象、可见敌军和建筑。敌方对象经过本地可见性过滤 |
| `economy` | 资金、电力、现存与在训步兵、排队费用。资金未知为 `null`，生产决策应检查 `complete` |
| `producers`、`yards`、`structures` | 生产者、建造场和已识别的开局建筑。生产队列为 `null` 表示未知 |
| `capabilities` | `canControl`、`canTrain` 和 `canBuild` 表示本快照可用的操作类别 |
| `navigationGrid` | 可选的地面通行网格。缺失时路径查询使用直接方向 |

按优先级从高到低返回最多 128 个候选。每份快照最多提交一条自动命令，其余动作在下次决策重新评估。宿主会核对单位归属、手动接管、当前队列、余额、在途命令和快照有效性。动作示例如下。

```ts
{ type: 'move', unitId: unit.id, direction: 'right' }
{ type: 'hold_ground', unitId: unit.id }
{ type: 'train', buildingId: producer.id, kind: 'peacekeeper' }
```

方向可选 `up`、`down`、`left`、`right`，每步目标相距 100 个世界单位。训练种类可选 `peacekeeper`、`javelin`、`attack_dog`，以建筑的 `costs` 为准。命令反馈包含动作、ID、状态及可选原因。状态包括跳过 `skipped`、已提交 `submitted`、已观测到效果 `confirmed`、拒绝 `rejected` 和结果未知 `unknown`。移动确认表示沿指定方向至少前进了 40 个世界单位，训练确认表示对应项目已入队。结果未知时宿主会阻止该单位或生产通道重复发令，等待可能到达的确认。确认窗口到期后，该通道在本局保持停用。

可用 `compose(...behaviors)` 组合行为，前面的行为有较高优先级。内置行为包括 `sentry()`、`rally(point)`、`scout(route)`、`baseDefense(radius)`、`autoReinforcement(targets, reserve)` 和 `opening(steps)`。用 `nearby(items, center, radius)` 查询附近对象，用 `nextStep(from, target, world.navigationGrid)` 查询下一步。返回的状态为 `move`、`arrived` 或 `unreachable`。

固定开局仅在具备建造能力的盟军原生对局提供。每个步骤包含 `kind` 和地图对应的世界坐标 `position: { x, y, z }`。可选 `power_plant`、`barracks`、`refinery`，每种最多补一座。框架根据建造场队列依次提出 `build` 和 `place`，选址最终由游戏验证。

## 运行和回放

在生成的项目目录中，先用 `npm run build` 编译。以下 PowerShell 命令分别用于预览、自动指挥、录制和离线回放，每次选择一条。

```powershell
npm start
npm.cmd start -- --control
npm.cmd start -- --record session.jsonl
npm.cmd start -- --replay session.jsonl
```

`--control` 会在每局具备操作能力时启用自动指挥。录制可与 `--control` 同用，文件路径需要尚未存在。每行保存一次实际的 Bot 输入和之前收到的命令结果。回放使用录制时的模式与结果，在本地重新计算候选动作，输出 JSON 行，整个过程可以离线运行。历史结果反映当时的对局，修改策略后产生的新动作不会改变录制数据。

宿主只允许一个决策在运行。计算期间新快照合并到最新一份，超过一秒采样时间差的候选失效。首轮加载和决策合计限时三秒，后续每次限时一秒。暂停、切换模式、手动接管、观测过期或切局均使旧决策失效。

当前 npm 包版本为 0.1.0，宿主检查 `Bot.apiVersion === 1`。升级时可以用新版仓库创建新模板，迁移自己的 `src/` 并重新编译。

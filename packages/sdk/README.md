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

## World v1 查询

在 `onStep(snapshot)` 中调用 `createWorld(snapshot)`。每次调用生成独立的只读视图，可以在同一帧传给多个行为。原来的 Snapshot、动作和回调继续可用。World 不跨进程序列化，旧录制也可以生成视图。

下面的 Bot 统计队友的单位和建筑，找到离己方建造场最近的可控维和步兵，并在附近出现可见敌人时提出固守。

```ts
import { Bot, createWorld, type Action, type BotContext, type Snapshot } from '@ra3-agent/sdk';

export default class WatchBot extends Bot {
  private log!: BotContext['log'];

  onStart(context: BotContext) {
    this.log = context.log;
  }

  onStep(snapshot: Snapshot): Action | undefined {
    const world = createWorld(snapshot);
    for (const ally of world.allies.players) {
      this.log(`玩家 ${ally.id}，观测到 ${ally.units.count} 个单位、${ally.buildings.count} 座建筑`);
    }
    const base = world.self.mainBase;
    if (!base) return;
    const guard = world.self.units.ofType('peacekeeper').available.closestTo(base);
    if (!guard || guard.control.stance !== 'guard') return;
    if (world.enemies.units.withinDistance(guard, 250).exists) {
      return { type: 'hold_ground', unitId: guard.control.id };
    }
  }
}
```

| 入口 | 含义 |
| --- | --- |
| `world.game` | 对局 ID、序号、采样时间、模式和操作能力。采样时间是 Unix 毫秒 |
| `world.self` | 本地 Player，附带 `economy` 和 `production`。后者包含 `producers/yards/structures` |
| `world.player(id)` | 查询本局玩家，未知返回 `undefined`。各玩家有 `units/buildings`，恰好观测到一座建造场时提供 `mainBase` |
| `world.allies`、`world.enemies` | 玩家列表、合并后的单位及建筑集合。名单已知时 `rosterKnown` 为 true，零单位玩家也保留。敌方集合只含本地可见对象 |
| `world.neutral.buildings` | 未被占领的中立科技建筑，不代表矿点 |
| `world.map.navigationGrid` | 可选通行网格。当前原生对局可能没有此数据 |

### 单位和建筑集合

- 用 `ofType(typeId)`、`excludeType(typeId)`、`filter(fn)`、`take(n)` 链式筛选。已识别的三类步兵和三类开局建筑统一接受 SDK 种类、演示名称和已知模板 ID。使用 `construction_yard` 查询各阵营建造场，其他类型按原始 ID 匹配。
- 用 `count`、`exists`、`first`、`items`、`map(fn)` 或 `for...of` 读取结果。`damaged` 只包含已知受损对象，`healthPercentage` 范围 0 到 1，未知为 `undefined`。
- `closestTo(target)`、`furthestFrom(target)`、`withinDistance(target, radius)` 和 `sortedByDistance(target)` 接受 XY 点或有 `position` 的对象。按世界坐标平面距离计算，半径含边界，同距保持输入顺序。无效坐标不参加空间计算，负数或非有限半径返回空集合。空集合的极值、`first` 和 `center` 返回 `undefined`。
- `world.self.units` 包含只能观测的对象。`available` 筛选可提交候选的对象，不表示空闲。用筛选后单位的 **`control.id`** 发令，`id` 是可能缺失的观测标识。建筑的 `available` 表示关联了当前可用的本地生产者或建造场，仍需检查队列、成本和余额。

### 不完整观测

`units.count` 和 `buildings.count` 只统计明细。本地及队友的 `unitCount/buildingCount` 为采集总数，`unitsComplete/buildingsComplete` 表示明细是否齐全。敌方不提供总数和完整性。旧录制缺少 `roster` 时按对象恢复已知玩家，名单、总数或血量未知时不推断为零。驻留、超出明细上限或失去视野均可能造成观测变化。

更多用法见 [custom-manager](../../examples/custom-manager/src/bot.ts) 和 [allied-baseline](../../examples/allied-baseline/src/bot.ts)。已有独立项目如使用旧的 `vendor/` 包，请先用当前仓库生成新项目并迁移源码，以便获得新增导出。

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

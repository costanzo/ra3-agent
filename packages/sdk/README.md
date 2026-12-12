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
| `custom-manager` | 替换 EnemyManager，查询附近仍存活或生命值未知的可见单位 |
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
| `configureManagers(managers)` | 每局注册、替换查询模块，依赖排序和初始化在此之后执行 |
| `onStart({ matchId, log })` | 第一份有效决策输入前调用，保存 `log` 可供后续输出 |
| `onCommandResult(result)` | 下次决策前接收上一批状态变化，按 `id` 关联同一条指令 |
| `onEvent(event, world)` | 按顺序接收本轮变化，可直接读当前 World。此时 Manager 尚未更新 |
| `onStep(snapshot)` | Manager 更新后，返回一个动作、有优先顺序的动作数组或空值 `undefined` |
| `onGameEnd({ matchId, result })` | 退局或切局时通知。当前结果固定为 `unknown`，停止和重载不表示对局结束 |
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

## 事件与 Manager

以下示例在缺电时记录信息，并通过默认 Manager 查询可用单位。继承 `Bot` 的旧脚本可以继续只实现 `onStep(snapshot)`。新脚本需要同时更新 SDK 和运行它的 Runner 或 Electron。

```ts
import { Bot, type BotContext, type ManagerRegistry, type WorldEvent, type World } from '@ra3-agent/sdk';

export default class MonitorBot extends Bot {
  private managers!: ManagerRegistry;
  private log!: BotContext['log'];

  configureManagers(managers: ManagerRegistry) {
    this.managers = managers;
    managers.register({
      id: 'monitor',
      requires: ['economy'],
      onFrame: (world, changes) => {
        if (changes.state === 'baseline') {
          this.log(`从第 ${world.game.sequence} 帧开始观察，电力余量 ${managers.get('economy').powerMargin ?? '未知'}`);
        }
      },
    });
  }

  onStart(context: BotContext) { this.log = context.log; }

  onEvent(event: WorldEvent, world: World) {
    if (event.type === 'power_shortage') {
      this.log(`第 ${world.game.sequence} 帧缺电 ${event.consumed - event.generated}`);
    }
  }

  onStep() {
    const units = this.managers.get('unit').available;
    if (units.exists) this.log(`可用单位 ${units.count}`);
  }
}
```

### 事件依据

| `event.type` | 触发条件 |
| --- | --- |
| `unit_appeared`、`unit_disappeared` | 己方或队友的可识别单位进入或离开观测明细。名册已知不完整时不比较相关玩家 |
| `enemy_spotted`、`enemy_lost` | 敌方单位进入或离开本地可见集合。离开时携带的是上次观测，不推断死亡 |
| `unit_owner_changed`、`unit_containment_changed` | 前后唯一且同类型的对象 ID 换主，或同一单位进入或离开驻留状态。可读 `previous` 和 `unit` |
| `unit_created`、`production_completed` | 演示模式在完整的本地名册里新增有训练完成标记的单位。先通知出现，再通知创建和生产完成。取消或清空队列不会单独触发 |
| `unit_destroyed` | 仅演示模式下同一可见敌军生命值由正值降至零 |
| `building_started` | 完整建造数据中，同一建造场的队列从空变为已识别的建筑任务 |
| `building_completed` | 上次已就绪的建筑离开待放置队列，且新位置出现对应类型的己方建筑。只覆盖已识别的开局建筑 |
| `power_shortage`、`power_restored` | 两次有效电力观测间跨过供需平衡点。持续缺电不重复通知，缺失读数不视为零 |

用 `eventSupport(world)` 查看当前来源能提供哪些确认信号。原生模式缺少可靠的单位创建、销毁、生产完成和胜负信号。无 ID 的对象仅用于帧内查询。回调收到的 `unit.id` 仅用于识别，发令前重新查询本帧的 `available` 与 `control.id`。

可独立使用 `new WorldDiffer().update(world)`，连续比较时保留同一实例。首帧、换局、来源变化、采样时间倒退或间隔至少 2500 毫秒时建立 `baseline`，不补发历史事件。连续帧为 `continuous`。短时跳帧为 `coalesced`，只比较实际观测到的两个端点。重复或乱序帧为 `ignored`，不会覆盖上次有效观测。调用 `reset()` 可手动清空基线。

两个宿主共用同一 worker。暂停、切换模式、断线和过期会使下一次有效决策重建基线。重载创建新实例。每一轮依次等待回执、事件、Manager 的 `onFrame(world, changes)` 和 Bot 的 `onStep`。退局先交付剩余回执和 `onGameEnd`，随后执行 Bot 的 `onEnd`，最后逆序清理已启动的 Manager。脚本超时或进程被强制终止时无法保证清理回调运行。

### 注册和替换

实现 `configureManagers` 后会自动提供以下查询。可以调用 `managers.replace(new MyEnemyManager())` 替换同 ID 的默认模块，完整代码见 [custom-manager](../../examples/custom-manager/src/bot.ts)。

| 注册名 | 默认实现 | 查询 |
| --- | --- | --- |
| `unit` | UnitManager | `units`、`available` |
| `building` | BuildingManager | `buildings`、`mainBase` |
| `economy` | EconomyManager | `economy`、`powerMargin` |
| `production` | ProductionManager | `production`、`idleProducers` |
| `map` | MapManager | `navigationGrid`、`neutralBuildings` |
| `path` | PathManager | `nextStep(from, target, limit?)`，依赖 `map` |
| `enemy` | EnemyManager | `units`、`buildings`、`nearby(point, radius)` |

第三方模块实现 `Manager`，注册时给出唯一 `id` 和可选 `requires`。依赖先启动、先更新，最后清理。重复 ID、找不到依赖和循环依赖会使启动失败。模块启动或更新抛错时，当前局停用该模块及其依赖方，其他模块继续执行。访问已停用模块会抛错，避免使用旧数据。Bot 回调直接抛错或整轮超时会使宿主暂停。Manager 不持有宿主的指令通道，候选动作仍需通过宿主校验。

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

`--control` 会在每局具备操作能力时启用自动指挥。录制可与 `--control` 同用，文件路径需要尚未存在。每个决策行保存实际的 Bot 输入和之前收到的命令结果。可选 `resetEvents` 记录基线重置，退局时另写 `match_end` 行及剩余回执。回放仍支持旧录制，切局或显式退局行触发 `onGameEnd`，单纯读到文件尾只做清理。回放使用录制时的模式与结果，在本地重新计算候选动作，每次决策输出一行 JSON，整个过程可以离线运行。历史结果反映当时的对局，修改策略后产生的新动作不会改变录制数据。

宿主只允许一个决策在运行。计算期间新快照合并到最新一份，超过一秒采样时间差的候选失效。首轮加载和决策合计限时三秒，后续每次限时一秒。暂停、切换模式、手动接管、观测过期或切局均使旧决策失效。

当前 npm 包版本为 0.1.0，宿主检查 `Bot.apiVersion === 1`。升级时可以用新版仓库创建新模板，迁移自己的 `src/` 并重新编译。

# RA3 Bot SDK v1

在独立目录编写 TypeScript Bot，使用 Node.js 22.12 或更高版本。`@ra3-agent/sdk` 同时提供编程接口和离线命令 `ra3-bot`。实时观察、指挥和录制只在 Electron 桌面端进行。Bot 子进程拥有当前用户的本机权限，只加载自己编写或信任的代码。

## 创建与启动

在 RA3 Agent 仓库根目录运行。创建命令会构建当前源码，把 SDK、TypeScript 和 esbuild-wasm 的 npm 包放入新项目的 `vendor/`，并生成 `bot.json`、项目清单、TypeScript 配置和 `src/bot.ts`。整个项目可以复制到其他目录。

```powershell
npm.cmd --prefix framework ci
npm.cmd --prefix framework run create:bot -- ../../my-ra3-bot hello-bot
Set-Location ../my-ra3-bot
npm.cmd install --offline
npm.cmd run check
npm.cmd test
```

`npm run check` 检查类型，`npm test` 编译并离线模拟两局。模拟从没有步兵的基地开始，按双矿运营目标评分。`hello-bot` 会显示 `goal_missed`，要检查它的移动逻辑，请在[桌面端](#在-electron-中运行)开启演示模式，或[回放](#offline)一段有步兵的录制。

| 模板名 | 可以学到什么 |
| --- | --- |
| `hello-bot`（默认） | 前往固定目标，进入目标范围后固守。需要坐标移动能力 |
| `sentry-bot` | 组合基地防守与步兵警戒，按顺序选择动作 |
| `production-bot` | 统计已有和在训步兵，预留 500 资金 |
| `custom-manager` | 替换 EnemyManager，查询附近仍存活或生命值未知的可见单位 |
| `allied-baseline` | 实机自动建造和放置精炼厂，负责开局、运营、补员和小队调度。演示跳过建筑开局，直接训练与调度 |
| `allied-infantry-rush` | 双兵营并训、按累计订单控制支出、侦察出生点与分波进攻。使用专用批量测试 `infantry-rush.json`，普通模拟按双矿评分 |
| `allied-air-rush` | 优先选择先进航空学，双营首波配合维和轰炸机，受阻时合流补员。协议购买与空袭需要原生单机对局 |
| `allied-armored-push` | 单营速重工，激流护矿，双矿升二级，守护者指示集火，步兵战车防空。车辆指挥和科技升级需要原生单机对局 |
| `allied-joint-offensive` | 盟军三路合击 · 无限岛。双矿开局，重工增造矿车沿岸展开哨站，建船坞出海豚、水翼船及科技允许的突击驱逐舰。装甲走高地，激流绕海，机场支援 |

也可在仓库根目录执行 `npm --prefix framework run build`，再用 `node framework/sdk/dist/cli.cjs framework/examples/allied-baseline/dist/bot.cjs --simulate` 离线测试示例。

## 机器人元数据与单文件分发

新建的独立项目在根目录生成 `bot.json` 和 `bot.schema.json`。默认名称来自项目目录，每个新项目都有独立的 `id`。发布同一个机器人的新版本时保留原 `id`，修改 `version` 和策略说明。可以直接在编辑器里修改以下示例。

```json
{
  "$schema": "./bot.schema.json",
  "id": "example.base-guard",
  "name": "基地卫队",
  "version": "1.2.0",
  "description": "巡逻矿区，发现敌方步兵时回防基地。",
  "faction": "allies",
  "tags": ["防守", "巡逻"],
  "apiVersion": 2
}
```

- 必填项为 `id`、`name`、`version`、`description`、`apiVersion`。标识以英文字母或数字开头，可含点、连字符和下划线。版本使用三段数字，可带预发布和构建后缀，例如 `1.2.0-beta.1`。
- 可选项为 `author`、`homepage`、`tags`、`faction`。阵营可填 `allies`、`soviet`、`japan` 或 `any`。当前 Bot API 是 `2`，与策略版本、npm 包版本分别维护。描述和名称使用单行文本，文件上限为 16 KiB。
- 在生成的项目中运行 `npm run build`，本地入口 `dist/bot.js` 依赖项目的 SDK 和其他模块。**分享单文件**时运行 `npm run bundle`，只需分发 `dist/bot.cjs`。默认模板会把 SDK 和策略模块打入文件，自行读取的外部资源仍需另行提供。改过元数据后也要重新打包。
- 项目需提供 `package.json` 的 `scripts.build` 和 `ra3Bot.entry`。脚本导入和 CLI 离线测试都要求有效的 RA3Bot 文件头。两种构建都会在入口开头生成带有 `==RA3Bot==` 标记的 JSON 注释。桌面端只读取文件头即可显示名称与版本。元数据由脚本作者提供，运行前仍需确认来源可信。

## 在 Electron 中运行

在「机器人」点「导入项目」选择含 `package.json` 的目录。项目需要提供 `scripts.build`，默认入口为 `dist/bot.js`、`dist/bot.cjs` 或 `dist/bot.mjs`，也可以通过 `package.json` 的 `ra3Bot.entry` 或 `main` 指定项目内的 JavaScript 文件。若已有编译产物，点「导入脚本」直接导入。

初次运行项目时先点「安装依赖」。当前源码版首次默认勾选「开局自动指挥」。想先看决策，在「对战中心」选择项目，取消勾选后点「准备对战」，对局中则点「启动观察」。桌面端会先构建项目。在「运行日志」查看 Bot 的输出和指令回执。点击「重新加载」可应用代码改动，也可勾选「文件变更时重新加载」。应用会保存最近选择的项目和重载设置。

## 编写决策

默认导出一个继承 `Bot` 的类。每局创建新实例。回调可以同步执行，也可以返回 Promise。

```ts
import { Bot, type Action, type Snapshot } from '@ra3-agent/sdk';

export default class MyBot extends Bot {
  onStep(world: Snapshot): Action[] {
    return world.units
      .filter(unit => unit.available && unit.stance === 'guard')
      .map(unit => ({ type: 'set_stance', stance: 'hold_ground', unitId: unit.id }));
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
| `onGameEnd({ matchId, result, reason })` | 离开对局进入加载或菜单为 `left_match`，对局 ID 直接改变为 `match_changed`。当前 `result` 为 `unknown`，胜负另看游戏结算。断线、停止、重载和观测中断不触发此事件 |
| `onEnd()` | 正常退局或关闭时调用，子进程有 500 毫秒清理时间 |

观察模式下 `world.mode` 为 `observe`。框架只展示候选动作，切到 `control` 后重新决策。两种模式共用本局 Bot 实例。需要实际执行才推进的状态应依据确认结果或新观测更新。暂停期间停止决策，重启指挥后继续使用本局实例。子进程异常、超时或动作格式错误时，桌面端暂停并显示错误。修复入口后在桌面端选择「重新加载」。

## World v1 查询

在 `onStep(snapshot)` 中调用 `createWorld(snapshot)`。每次调用生成独立的只读视图，可以在同一帧传给多个行为。World 读取 `observedUnits` 的状态，通过显式 `controlId` 关联本地控制对象。仅观测 ID 相同的单位不能因此获得控制权。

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
      return { type: 'set_stance', stance: 'hold_ground', unitId: guard.control.id };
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
| `world.map.terrain` | 本局的静态地形，地图加载完成前为 `undefined` |

### 单位和建筑集合

- 用 `ofType(typeId)`、`excludeType(typeId)`、`filter(fn)`、`take(n)` 链式筛选。可按目录中的模板名、ID、旧短名或演示名称查询。使用 `construction_yard` 匹配三阵营建造场，使用具体模板限定阵营。未知对象按原始 ID 匹配。
- 用 `ofFamily('牛蛙载具')` 合并陆地与海上出厂的模板。`ofType('riptide')` 保留两种激流，传完整模板名或十六进制 ID 时仅取对应变体。`withTag('SUBMARINE')` 匹配阿库拉、长枪、海翼三个模板，包含变形后的天翼。
- 用 `count`、`exists`、`first`、`items`、`map(fn)` 或 `for...of` 读取结果。`damaged` 只包含已知受损对象，`healthPercentage` 范围 0 到 1，未知为 `undefined`。
- `closestTo(target)`、`furthestFrom(target)`、`withinDistance(target, radius)` 和 `sortedByDistance(target)` 接受 XY 点或有 `position` 的对象。按世界坐标平面距离计算，半径含边界，同距保持输入顺序。无效坐标不参加空间计算，负数或非有限半径返回空集合。空集合的极值、`first` 和 `center` 返回 `undefined`。
- `world.self.units` 包含只能观测的对象。`available` 筛选可提交候选的对象，不表示空闲。用筛选后单位的 **`control.id`** 发令，`id` 是可能缺失的观测标识。建筑的 `available` 表示关联了可用的本地生产、建造或维护能力。各项操作分别检查队列、成本、状态和余额。

### 不完整观测

`units.count` 和 `buildings.count` 只统计明细。本地及队友的 `unitCount/buildingCount` 为采集总数，`unitsComplete/buildingsComplete` 表示明细是否齐全。敌方不提供总数和完整性。缺少 `roster` 时按观测对象整理已知玩家，名单、总数或血量未知时不推断为零。驻留、超出明细上限或失去视野均可能造成观测变化。

更多用法见 [custom-manager](../examples/custom-manager/src/bot.ts) 和 [allied-baseline](../examples/allied-baseline/src/bot.ts)。

## 事件与 Manager

以下示例在缺电时记录信息，并通过默认 Manager 查询可用单位。继承 `Bot` 的脚本可以只实现 `onStep(snapshot)`。开发新脚本时请使用与桌面端配套的 SDK。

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
| `building_completed` | 上次已就绪的建筑离开待放置队列，且新位置出现对应类型的己方建筑。只覆盖已识别的盟军建筑 |
| `power_shortage`、`power_restored` | 两次有效电力观测间跨过供需平衡点。持续缺电不重复通知，缺失读数不视为零 |

用 `eventSupport(world)` 查看当前来源能提供哪些确认信号。原生模式缺少可靠的单位创建、销毁、生产完成和胜负信号。无 ID 的对象仅用于帧内查询。回调收到的 `unit.id` 仅用于识别，发令前重新查询本帧的 `available` 与 `control.id`。

可独立使用 `new WorldDiffer().update(world)`，连续比较时保留同一实例。首帧、换局、来源变化、采样时间倒退或间隔至少 2500 毫秒时建立 `baseline`，不补发历史事件。连续帧为 `continuous`。短时跳帧为 `coalesced`，只比较实际观测到的两个端点。重复或乱序帧为 `ignored`，不会覆盖上次有效观测。调用 `reset()` 可手动清空基线。

桌面端与 SDK 离线测试共用 Bot 工作进程的实现。实时对局中，暂停、切换模式、断线和过期会使下一次有效决策重建基线。重载创建新实例。每一轮依次等待回执、事件、Manager 的 `onFrame(world, changes)` 和 Bot 的 `onStep`。退局先交付剩余回执和 `onGameEnd`，随后执行 Bot 的 `onEnd`，最后逆序清理已启动的 Manager。脚本超时或进程被强制终止时无法保证清理回调运行。

### 注册和替换

实现 `configureManagers` 后会自动提供以下查询。可以调用 `managers.replace(new MyEnemyManager())` 替换同 ID 的默认模块，完整代码见 [custom-manager](../examples/custom-manager/src/bot.ts)。

| 注册名 | 默认实现 | 查询 |
| --- | --- | --- |
| `action` | ActionManager | 注册行为、取消任务、预留资金并生成当轮候选 |
| `unit` | UnitManager | `units`、`available` |
| `building` | BuildingManager | `buildings`、`mainBase` |
| `economy` | EconomyManager | `economy`、`powerMargin` |
| `production` | ProductionManager | `production`、`idleProducers` |
| `map` | MapManager | `bounds`、`terrain`、`at(point)`、`neutralBuildings` |
| `resource` | ResourceManager | `resources` 和 `expansions(from)`，依赖 `map`、`building` |
| `path` | PathManager | `nextStep(from, target, limit?)`、`nextGroundStep(from, target, limit?)`，依赖 `map` |
| `enemy` | EnemyManager | `units`、`buildings`、`nearby(point, radius)` |
| `squad` | SquadManager | `members(id)`、`owner(unitId)`、`memberships`，按控制 ID 管理本局小队 |
| `groups` | GroupManager | `create(number, unitIds)`、`get(number)`、`remove(number)`，按编号保存本局的多单位选择 |

第三方模块实现 `Manager`，注册时给出唯一 `id` 和可选 `requires`。依赖先启动、先更新，最后清理。重复 ID、找不到依赖和循环依赖会使启动失败。模块启动或更新抛错时，当前局停用该模块及其依赖方，其他模块继续执行。访问已停用模块会抛错，避免使用旧数据。Bot 回调直接抛错或整轮超时会使宿主暂停。Manager 不持有宿主的指令通道，候选动作仍需通过宿主校验。

## 游戏目录和逐帧能力

用只读的 `catalog` 查询静态关系。下面的例子中，同一类激流有陆上和海上两个生产模板。按短名查询会得到两座生产建筑，按具体模板查询只返回对应的生产建筑。

```ts
import { catalog, catalogVersion } from '@ra3-agent/sdk';

const guardian = catalog.unit('guardian');
const factory = catalog.building('war_factory');
const options = catalog.productsFor('war_factory');    // 按装甲工厂的生产顺序排列
const producers = catalog.producersFor('riptide');     // 装甲工厂和船坞
const ground = catalog.producersFor('AlliedAntiInfantryVehicle_Ground');
const forms = catalog.formsFor('riptide');             // 两种形态的护甲、机动和技能资料
const cannon = catalog.weapon('AlliedAntiVehicleVehicleTech1Cannon');
const prices = options.map(item => [item.name, item.cost]);
const version = catalogVersion.contentHash;
```

单项查询找不到匹配项时返回 `undefined`。关系查询的数组在初始化时建立一次，未知类型返回空数组。游戏里的每辆车仍有自己的实例 ID、位置、生命值和当前武器状态。生产目录列出基础选项与价格，实际下单前仍需检查当前帧的 `building.canTrain`。

`gameCatalog.objects` 列出已知单位和建筑，`gameCatalog.protocols` 列出已识别协议。用 `gameObject('AlliedFighterAircraft')`、`gameObject('0x3C82B910')` 或旧短名查询定义。未知类型返回 `undefined`。对象的 `products`、`requires`、`variants` 为模板 ID，`kind` 是动作与费用表的键。海陆激流共用 `riptide`，具体模板由生产建筑决定。协议定义的 ID 为十六进制字符串，选取动作接收数值 ID。

| 要做什么 | 在当前帧检查什么 |
| --- | --- |
| 训练 | 用 `building.canTrain(type, count)` 筛选，再返回 `building.train(type, count)`。省略数量或传 1 表示单训，传 5 表示请求最多五个。传模板名、ID 或短名。`building.producer?.costs` 仅含已解锁单位，`building.producer?.disabledReasons?.[kind]` 可给出未解锁原因 |
| 建造和放置 | 每帧调用 `building.construct(type, { x, y, z })`。空闲时提出建造，同类项目就绪后提出放置。该方法使用指定位置，自动选址另用 `BuildOrder`。可用 `building.canConstruct(type, position)` 预检队列及预算。建筑锁定状态见 `building.yard?.disabled` 和 `building.yard?.disabledReasons` |
| 指挥 | 用 `world.self.units.available` 找到本地对象，按需调用 `moveTo(point)`、`setStance(stance)`、`setMode(alternate)`、`canAttack(target)` 或 `attack(target)`。移动终点由宿主复核，指定攻击仍要求单位与目标都符合限制 |
| 技能 | 在 `unit.abilities` 查找当前可用的技能，例如 `unit.useAbility('return')`。位置目标传 `{ type: 'position', x, y, z }`。单位目标传 `{ type: 'unit', playerId, targetId }`。缩小光线限可见敌方载具。间谍的 `disguise` 接受可指定的可见敌方步兵，也接受身份明确的己方或盟友步兵，排除自身、死亡和驻留对象 |
| 展开和撤出 | 三阵营海陆基地车用 `unit.deploy()`，升阳核心用 `unit.deployCore()`。乘员或驻军用 `passenger.evacuate()`，影响整车或整栋建筑。两者均有专项检查 |
| 维护 | 按 `building.maintenance` 的读数使用 `building.repair(true)`、`building.repair(false)` 或 `building.sell()`。出售会影响实际对局，建议先在观察模式检查决策 |

这些方法返回动作提案，脚本需要在 `onStep` 返回提案。条件不足时方法可返回 `undefined`。目录包含三阵营的静态数据。脚本应以本帧的选项、能力、队列和回执为准，尤其是快照缺少 `actors` 或 `maintenance` 时。协议购买、科技升级、核心展开和指定攻击各有独立的支持范围。

### 独立项目示例 · 补充两架阿波罗

在新项目里只编辑 `src/`。下面的两个文件只使用公开 SDK。机场已建成、队列空闲且资金充足时，每帧最多提出一架。已有、在训及已提交的飞机合计达到两架后停产。最多选两架可用的阿波罗，优先拦截各自 900 范围内最近的可攻击目标。900 是这个脚本的拦截半径，可以自行调整。

`src/air/plan.ts`

```ts
import { createWorld, productionCount, type Action, type Snapshot } from '@ra3-agent/sdk';

export function patrol(snapshot: Snapshot) {
  const kind = 'AlliedFighterAircraft';
  const world = createWorld(snapshot);
  const orders: Action[] = [];
  for (const fighter of world.self.units.ofType(kind).available.take(2)) {
    const target = world.enemies.units
      .withinDistance(fighter, 900)
      .filter(enemy => fighter.canAttack(enemy))
      .closestTo(fighter);
    const shot = target && fighter.attack(target);
    if (shot) orders.push(shot);
  }
  const count = productionCount(snapshot, kind);
  if (count.complete && count.total < 2) {
    const bases = world.self.buildings.ofType('airfield');
    const train = bases.filter(base => base.canTrain(kind)).first?.train(kind);
    if (train) orders.push(train);
  }
  return orders;
}
```

`src/bot.ts`

```ts
import { Bot, type Snapshot } from '@ra3-agent/sdk';
import { patrol } from './air/plan';

export default class AirPatrol extends Bot {
  onStep(snapshot: Snapshot) {
    return patrol(snapshot);
  }
}
```

运行 `npm run build` 后导入项目，或用 `npm run bundle` 导出 `dist/bot.cjs`。离线模拟没有机场，空决策符合预期。用含空闲机场的录制检查训练提案，用同时有可控阿波罗和可见敌机的录制检查拦截提案。脚本没有建机场、补弹或返航逻辑。

## 观测与动作

| 字段 | 说明 |
| --- | --- |
| `matchId`、`sequence`、`capturedAt` | 当前对局、快照序号和 Unix 毫秒时间 |
| `units` | 已识别且具有控制句柄的盟军维和步兵、标枪导弹兵与警犬。检查 `available` 后提出动作 |
| `vehicles`、`aircraft` | 可选的本地车辆与维和轰炸机控制句柄。两者都独立于 `units`，按本帧提供的读数使用 |
| `actors`、`maintenance` | 可选的原生单位控制和建筑维护读数，按对象 ID 关联。按当前帧的能力判断可用性 |
| `observedUnits`、`enemies`、`buildings` | 观测对象、可见敌军和建筑。单位可含 `targetKind`、`targetable` 和 `airborne`。敌方对象经过本地可见性过滤 |
| `evacuations` | 按容器分组的可撤出乘员。用 `containerId`、`containment`、`passengers` 与 `available` 判断整组是否可操作 |
| `economy` | 资金、电力、排队费用和在途生产请求。资金未知为 `null`，生产决策应检查 `complete` |
| `protocolPoints`、`protocols`、`selectableProtocols` | 可选的本方剩余点数、已选协议及本帧可购买的协议 ID。`createWorld(frame).self` 也提供这三个字段 |
| `activatableProtocols` | 本帧可激活的协议 ID，当前仅演示支持 |
| `producers`、`yards`、`structures` | 训练单位的建筑、建造建筑的生产者和已识别的可建建筑。同一建筑可能出现在两组生产者中。生产队列为 `null` 表示未知 |
| `capabilities` | `canControl`、`canTrain`、`canBuild` 和可选 `moveTo`、`directAttack`、`directBuildingAttack` 表示本帧能力。原生指定攻击还需检查 `unit.directAttack`。基地车展开另查 `deployment`，核心展开查 `actors` |
| `deployment`、`manualUnits` | 可选的三阵营基地车及其位置、可用性，以及宿主已接管的单位 ID。基地车与普通步兵控制集合分开 |
| `terrain` | 本局的地图范围、高程、水位和可选地标。原生与演示模式都按局加载，缺图时先等待 `capabilities.moveTo` |

按优先级从高到低返回最多 128 个候选。每份快照最多提交一条自动命令，其余动作在下次决策重新评估。宿主会核对单位归属、手动接管、当前队列、余额、在途命令和快照有效性。动作示例如下。

```ts
{ type: 'move', unitId: unit.id, target: { x: 1800, y: 2100 } }
{ type: 'set_stance', stance: 'hold_ground', unitId: unit.id }
{ type: 'train', buildingId: producer.id, kind: 'peacekeeper', count: 1 }
```

直接返回 `train` 动作时必须填写 `count`，取值为 1 或 5。调用 `building.train(type)` 时 SDK 会填写 1。训练种类由目录生成。原有短名包括 `peacekeeper`、`javelin`、`attack_dog`、`engineer`、`riptide`、`ifv`、`guardian`、`vindicator`，以建筑的 `costs` 为准。命令反馈包含动作、ID、状态及可选原因。状态包括跳过 `skipped`、已提交 `submitted`、已确认 `confirmed`、拒绝 `rejected` 和结果未知 `unknown`。训练确认表示对应项目已入队。各类动作的确认证据见下表。

### 批量训练和整组撤出

- 用 `barracks.train('peacekeeper', 5)` 提交一次批量请求。当前要求队列为空，预算按五份单价和任务预留款复核。原生和演示的 `confirmed` 只表示看到同类产品入队，实际接收数量可能少于五。用 `productionCount(frame, kind)` 查询已有、排队及在途数量。内置 `ProductionPlan` 仍按单个下单。离线兵营一次扣除五份费用，随后逐个出兵。
- 乘员没有普通控制句柄，从 `world.self.units.filter(u => u.contained)` 查询。用 `passenger.evacuate()` 或 `evacuate(frame, passengerId)` 提出全员撤出。传乘员 ID，宿主复核容器和全组成员。任一成员或容器被手动接管时跳过，禁止用 `useAbility('unload')` 绕开。超时未知后禁止本局对该容器重复撤出。

### 坐标移动

使用配套的启动器和宿主。原生对局加载地图后可指定绝对世界坐标。Bridge 用本局地形插值计算目标高度，向游戏提交移动终点，由游戏选择实际路线。地图范围内的点仍可能不可达，见[无限岛跨坡短测](../../docs/v1/verification.md#move06)。演示和离线模拟直接更新位置，地面移动与集结点需要陆地，演示飞机可以飞到地图范围内的水面上方。

```ts
import { Bot, createWorld, unitActionReason, type Snapshot } from '@ra3-agent/sdk';

export default class RallyBot extends Bot {
  onStep(frame: Snapshot) {
    if (!frame.capabilities.moveTo) return;
    const unit = createWorld(frame).self.units.ofType('peacekeeper').available.first;
    if (!unit) return;
    const action = unit.moveTo({ x: 1800, y: 2100 });
    if (!unitActionReason(frame, action)) return action;
  }
}
```

- `moveTo(unit, point)` 接受 `frame.units`、`frame.vehicles` 中的单位或控制 ID，等价于 `moveTo(unit.id, point)`。World 视图中的步兵用 `unit.moveTo(point)`，内部取 `control.id`。这些方法只构造候选，需从 `onStep` 返回。目标只取有限的 X、Y。保持绝对终点固定，避免每帧按新位置重新加偏移。
- `squads.moveTo(id, point, frame)` 为已编组小队设置集结点，返回各可用队员的本帧候选。也可先 `retreat(id, point)` 再 `movement(id, frame)`。每帧最多发一条自动指令，先出发的队员确认起步后，其他成员就能陆续出发。
- `frame.units[i].movement` 或 World 单位的 `control.movement` 提供 `target` 和 `state`。`submitted` 等待起步，后续快照任意方向位移至少 5 个世界单位记作 `moving`，距目标不超过 30 记作 `arrived`。移动回执 `confirmed` 可以只表示起步，绕坡时允许先远离目标。需要到达后才执行的动作请检查目标和实际距离。
- 目标相差不超过 30 视作同一目标。行进中抑制重复请求。已提交后 5 秒未起步，或起步后 5 秒仍未离开上一个进度点的 30 单位范围，记作 `stuck`。策略可再次提出同目标一次，重试仍受阻记作 `failed`。更换目标可重新规划。实际发送结果未知仍受通道保护。接管标记 `interrupted`，快照失效、暂停、切局或单位消失时清除跟踪。清理跟踪不会给游戏发停止指令。
- `movementFor(frame, unit, point)` 需要 `capabilities.moveTo` 和有效的地图数据。目标不可达或动作不可用时返回 `undefined`。`AlliedSquads` 的自定义 `route` 可返回 `{ state: "move", target }` 指定下一处坐标，返回 `undefined` 时使用默认路线。

可用 `compose(...behaviors)` 组合行为，前面的行为有较高优先级。内置行为包括 `sentry()`、`rally(point)`、`scout(route)`、`baseDefense(radius)`、`autoReinforcement(targets, reserve)` 和 `opening(steps)`。用 `nearby(items, center, radius)` 查询附近对象，用 `nextStep(from, target, frame.terrain)` 估算地面单位的下一步。返回的状态为 `move`、`arrived` 或 `unreachable`。

### 数字编组与统一下令

在 `configureManagers` 取得 `groups`，从首个可用帧开始用本方单位的控制 ID 编组。下面的 Bot 选取前两名可用步兵，编入 1 组，尝试一次行进攻击。示例坐标适用于演示地图。

```ts
import { Bot, type GroupManager, type ManagerRegistry, type Snapshot } from '@ra3-agent/sdk';

export default class GroupBot extends Bot {
  private groups!: GroupManager;

  configureManagers(managers: ManagerRegistry) {
    this.groups = managers.get('groups');
  }

  onStep(frame: Snapshot) {
    if (this.groups.get(1)) return;
    const ids = frame.units.filter(unit => unit.available).slice(0, 2).map(unit => unit.id);
    if (ids.length === 2) return this.groups.create(1, ids)?.attackMove({ x: 3350, y: 2850 });
  }
}
```

后续帧用 `const group = this.groups.get(1)` 取回。每次从下表选一个动作返回给宿主。临时下令可直接用 `unit.group([otherId], { type: 'stop' })`。

| 调用 | 作用 |
| --- | --- |
| `group?.moveTo(point)`、`group?.attackMove(point)` | 整组普通移动或行进攻击。目的地需要本局地形 |
| `group?.attack(enemy)` | 集火同一可见目标。每名成员都要具备指定攻击能力，且目标在各自射程内。演示限敌方单位 |
| `group?.stop()`、`group?.scatter()` | 整组停止或散开 |
| `group?.setStance('hold_ground')` | 统一姿态。还可用 `guard`、`aggressive`、`hold_fire` |

- 编号为 0–9，每组 2–32 个不同的控制 ID，允许混合兵种和跨组复用。用 `group.memberIds` 查看成员，`groups.remove(1)` 解散。创建失败返回 `undefined` 并保留原组，成功覆盖后旧引用不能下令。
- 组内成员暂时忙碌或单位明细被截断时不会自动拆分指令。手动接管、阵亡或完整名册确认缺席时移除该成员，少于两人自动解散。切局清空。机器人编号、桌面手动编号、游戏内快捷键互相独立。
- `group` 一次提交一条指令，共用一份回执。任一成员不满足要求时放弃该次整组指令。收到提交回执后仍需观察移动、开火和姿态变化。原有 `squad` 继续负责步兵角色、补员和逐人寻路。

### 路径点、巡逻和多单位计划

在对局中，先从 `createWorld(frame).self.units.available` 选择单位。以下函数返回一个候选动作。由 Bot 在需要开始路线的那一帧返回它，避免每帧重置队列。

```ts
import { moveTo, patrol, plan, waypoints, type AttackOrder, type Point } from '@ra3-agent/sdk';

function flank(lead: string, wing: string, via: Point, end: Point) {
  return plan([moveTo(lead, via), moveTo(wing, end, 'attack'), moveTo(lead, end, 'force')]);
}

function focus(unitId: string, via: Point, shot: AttackOrder) {
  return waypoints(unitId, [{ type: 'move', target: via }, shot]);
}

function watch(unitId: string, posts: Point[]) {
  return patrol(unitId, posts, 'attack');
}
```

| 操作 | World 或 SDK 调用 | 约束 |
| --- | --- | --- |
| 移动 | `unit.moveTo(point, mode)`、`moveTo(id, point, mode)` | 省略模式为普通移动。行进攻击用 `attack`，突击移动用 `assault`，强制移动用 `force`，倒退用 `reverse`。倒退限适用载具 |
| 路径点 | `unit.waypoints(steps)` | 本单位按顺序移动或指定攻击。可将 `unit.attack(enemy)` 返回的有效动作作为一步 |
| 循环巡逻 | `unit.patrol(points, mode)` | 自动追加提交时的原位，只接受移动。Demo 和离线演练循环，原生是否自动重复待验证 |
| 协同计划 | `plan([moveTo(idA, a), moveTo(idB, b)])` | 每步自带控制 ID。多个单位一起接收计划，各自按先后顺序执行。没有跨单位的到达等待 |
| 队形移动 | `unit.formation([otherId], point, 2, Math.PI / 2)` | 其他成员不含主单位，合计 2 至 32 个不同单位。列数从 1 到总人数，角度为负 π 到正 π 的弧度，默认 0 |
| 停止、散开 | `unit.stop()`、`unit.scatter()` | 对单个单位下达即时命令 |
| 建筑集结点 | `building.rally(point)` | 只作用于能生产单位的本地建筑。原有 `rally(point)` 行为负责调动现有部队 |

路线最多 31 步。使用控制 ID，不能传队名。宿主和 Bridge 会复核每一位执行者和每个目标。任一成员被手动接管、进入载具或失效时，不发送整个自动计划。指定攻击仍要求提交时可见、可打且在当前射程内。接近远处敌人可先用行进攻击，观察到进入射程后再下达指定攻击。战斗中停留也可能触发移动停滞判定。

原生模式限 Steam TUC 1.12 的单机遭遇战。玩家已进入路径点或计划模式时，依赖当前选择的命令会返回忙。命令流部分写入后失去确认时，先核对游戏状态，避免整组重发。Demo 与离线演练按采样推进路线，队形间隔按 60 个世界单位估算，移动模式只模拟位置变化。离线演练没有攻击结算。

### 动作能力表

| SDK 动作 | 演示 | Windows 原生盟军 | 确认证据 |
| --- | --- | --- | --- |
| `move` + `target` | 校验终点 | 有地形时可提交，无限岛实测通过 | 观测到起步或已在目标范围 |
| `move` + `target` + `mode` | 校验终点、倒退对象 | 已接入，待实机 | 观测起步，交战或朝向需另核对 |
| `route`、`formation`、`stop`、`scatter` | 支持 | 已接入，待实机 | 宿主只报告提交状态，不能据此推断整条路线已完成 |
| `group` | 支持 | 已接入，待实机 | 整组一次提交，不能由回执推断全员完成 |
| `rally` | 新兵按集结点出厂 | 已接入，待实机 | 宿主只报告提交状态，观察后续新兵位置 |
| `set_stance` | 支持 | 有姿态读数时支持 | 后续快照姿态与请求一致 |
| `set_mode` | 不支持 | 有 `alternateMode` 读数的单位 | 后续快照中同一单位的模式与 `alternate` 一致 |
| `attack` | 仅可见、存活、在范围内的单位 | 支持在范围内指定可见敌军或敌方建筑，待实机验证 | 演示观察同玩家同 ID 目标生命降低。原生成功提交后以 `submitted` 结束，无法据此判断命中 |
| `return_to_base` | 不支持 | 仅支持带 `canReturn` 的维和轰炸机 | 成功提交后以 `submitted` 结束，降落和补弹需要另行观察 |
| `deploy` | 不支持 | 有 `deploy/position` 能力的三阵营海陆基地车，己方建筑明细完整且没有建造场 | 完整快照中原车消失，原位置 100 范围内出现己方同阵营的新建造场 |
| `deploy_core` | 不支持 | 十种升阳核心，当前可原地展开 | 核心消失且附近出现对应新建筑 |
| `pause`、`resume`、`cancel` | 有可靠身份的队首 | 不支持 | 暂停和继续看同一项状态改变，取消只到 `submitted` |
| `activate_protocol` | 侦察扫描 | 不支持 | 收到本次回执并观察到冷却 |
| `evacuate` | 不支持 | 本地载具乘员与建筑驻军 | 同组原有乘员在后续快照中全部存活、身份一致且已离开容器 |
| `use_ability` | 不支持 | 本帧存在且目标匹配的技能 | 仅确认提交 |
| `repair` | 不支持 | 建筑可读维修状态 | 后续维修状态与请求一致 |
| `sell` | 不支持 | 本帧允许出售的建筑 | 仅确认提交，建筑消失也可能是被摧毁 |
| `train` | 单个或五个 | 按生产目录申请单个或五个 | 对应生产者的队列中出现该项。批次实际数量另查 |
| `upgrade_clearance` | 不支持 | 空闲盟军建造场升级二级许可 | 同一建造场后续显示 `researching` 或 `unlocked`，训练仍以重工的 `costs` 为准 |
| `build`、`place` | 不支持 | 有建造场和对应选项时支持 | 分别确认入队与目标位置建筑落地 |

`set_stance` 接受 `guard`、`aggressive`、`hold_ground`、`hold_fire`。`deploy` 和 `deploy_core` 只传 `unitId`，位置由宿主绑定。只开放已登记且当前快照声明的技能。

原生快照中，`unit.alternateMode === false` 表示主模式，`true` 表示副模式，缺省表示无法切换。用 `{ type: 'set_mode', unitId: unit.id, alternate: true }` 让维和举盾或让标枪切到激光锁定，传 `false` 恢复常规武器。模式确认仅表示武器切换成功。实际锁定与开火仍由游戏执行。

### 升阳核心示例

将以下代码放入新项目的 `src/bot.ts`。使用配套版本，先关闭开局自动指挥，在观察模式检查提案。示例从已有的升阳建造场申请一枚电厂核心，或使用场上第一枚己方电厂核心。检测到瞬息发电机时停止。每局最多提交一次训练和一次展开，结果未知或核心损失后由玩家检查。

```ts
import { Bot, coreFor, createWorld, productionCount, type CommandResult, type Snapshot } from '@ra3-agent/sdk';

export default class CoreBuilder extends Bot {
  private ordered = false;
  private unpacking = false;

  onCommandResult({ action, status }: CommandResult) {
    if (status !== 'submitted' && status !== 'confirmed' && status !== 'unknown') return;
    if (action.type === 'train') this.ordered = true;
    if (action.type === 'deploy_core') this.unpacking = true;
  }

  onStep(frame: Snapshot) {
    if (this.unpacking || frame.source !== 'native' || !frame.constructionComplete) return;
    if (!frame.roster?.self.buildingsComplete) return;
    const core = coreFor('JapanPowerPlant');
    const { buildings, units } = createWorld(frame).self;
    if (!core || buildings.ofType(core.deploysInto).exists) return;

    const mobile = units.ofType(core.id).first;
    if (mobile) return mobile.deployCore();

    const count = productionCount(frame, core.kind);
    if (this.ordered || !frame.roster.self.unitsComplete || !count.complete || count.total > 0) return;
    const yards = buildings.ofType('JapanConstructionYard');
    return yards.filter(yard => yard.canTrain(core.id)).first?.train(core.id);
  }
}
```

- `coreFor(buildingType)` 按建筑模板名、ID 或变体查找可生产的核心。核心的 `deploysInto` 指向规范建筑 ID。墙段仍用 `construct`。建造场的训练与建造共用队列。
- `unit.deployCore()` 和 `deployCore(frame, unitId)` 只在原生可控且己方单位身份和建筑明细完整时提案。原生单位明细最多 100 行。超出后若有完整身份名单 `frame.roster.self.unitIdentities`，仍能核对已显示的核心是否在场。仅有身份的单位不能下令，`unitsComplete` 仍为假。宿主绑定当前坐标，已在部署中、手动接管、失去技能或横向位移超过 10 时跳过。有地图时排除越界和明确在陆地上的船坞。需要选址时先用 `moveTo`，等后续快照到达再展开。明确拒绝后同一任务会停止重试，重新选址后给新任务分配独立的 `task.id`。示例只演示原地展开，地块、障碍、矿点和最终放置由游戏判定。
- 原核心离开完整名单，且原位置 100 范围内出现己方新 ID、匹配目标类型且存活的建筑才算确认。超时 12 秒返回 `unknown`。建筑出现后还要检查生产条件。盟军采矿车和苏联史普尼克勘探车的前哨站沿用位置技能 `useAbility('deploy', { type: 'position', x, y, z })`，仅确认提交。

### 生产条件和队列

原生己方建筑的 `building.structureReady` 与 `frame.buildings` 中的同名字段表示建筑是否已完成展开并处于可满足建筑前置条件的状态。展开中为 `false`，旧录制或缺少读数时为 `undefined`。例如盟军指挥哨站出现时可能已经满血，等它展开后才能使用周围的建造范围。对已付款的建筑可先等待，再用同一哨站的最新位置复查选址。生产者、控制权、落点合法性仍需单独核对。

`building.productionOption(type)` 查询当前生产者上指定产品的 `typeId`、`name`、`cost`、`structure`、`disabledReason` 和可选 `requirements`。遍历全部选项用 `building.productionOptions`，仅己方提供。缺少选项或读数时保留未知状态。

| 条件 | 解释 |
| --- | --- |
| `producerReady` | `true` 已就绪，`false` 尚未就绪，`null` 读数未知 |
| `missingStructures` | 本帧未满足的全部前置建筑 ID。用 `gameObject(id)?.name` 查名 |
| `upgrade` | `not_required` 无需升级，`met` 已满足，`missing` 尚未满足，`unknown` 无法确定。多种许可任选其一时，任一满足即可 |

生产条件满足后仍需检查预算、队列和接管。可以用 `building.upgradeClearance()` 申请已有的盟军二级许可，费用为 1500。其他科技研究暂不支持。

`building.productionQueue` 按顺序列出本地项目，字段包括可选 `id`、`typeId`、可选 `kind`、`name`、`progress`（0–100 或 `null`）及可选 `state`。空数组表示空闲，`null` 表示无法读取，字段缺失表示该来源未提供。原生模式只读。演示模式可对有可靠 UUID 的队首返回 `building.pauseProduction(id)`、`resumeProduction(id)` 或 `cancelProduction(id)`。每帧重新取队首，避免误操作同名项目。

### 单位资料、朝向和潜艇

`unitProfile(unit)` 可以传入单位、模板名、十六进制 ID、目录短名或图鉴中英文全名。名称指向家族基础模板，已知的 `typeId` 优先。未知对象和建筑返回 `undefined`。`gameCatalog.units` 提供 77 个家族的 89 个只读形态，包括 5 个仅供查询的伴生和战役模板。生产选项和控制权限仍按本帧检查。

```ts
import { createWorld, unitDomain, unitProfile, type Snapshot } from '@ra3-agent/sdk';

export function observeSubmarines(frame: Snapshot) {
  return createWorld(frame).enemies.units.withTag('SUBMARINE').map(unit => ({
    id: unit.id,
    name: unitProfile(unit)?.name,
    facing: unit.facing, // 机体角度，单位为弧度。0 是有效读数。
    height: unit.position.z,
    domain: unitDomain(unit),
    submerged: unit.submerged,
  }));
}
```

- `faction` 表示模板阵营，所属玩家看 `playerId` 和 `ownership`。`facing` 与行进方向、编队角度、炮塔朝向相互独立。桌面单位明细按度数显示。原生坐标零方向和转向正负待实测。
- `overWater` 表示位于水域上方，`airborne` 表示按空中目标处理，两者可以同时为真。后者无法证明飞机已经离开机场。`submerged` 为潜艇模板的潜航标志，`false` 仅表示标志清除，过渡动作仍可能在进行。
- `unitDomain(unit)` 综合读数和已知模式，返回 `ground`、`water`、`air`、`submerged` 或 `undefined`。旧帧只有「海翼形态」时无法判断浮潜。静态标签、未重新确认的敌方可见性、驻载和过期快照都不能证明当前朝向或浮潜。
- `health`、`price`、`buildSeconds` 为基础值。当前血量、生产报价和可用性看快照。`sight`、`shroudRange`、`detectionRange` 分别为视野、探图和反隐距离，反隐距离不能直接用于反潜。`transportCapacity` 是载员上限。`geometry` 记录形状、尺寸与偏移。`powers` 提供家族技能模板和基础冷却秒数。
- `locomotorProfile(unit, condition?)` 根据水陆、空中状态和可选移动条件选出移动器。多种移动器仍匹配时返回 `undefined`。`value` 是标称速度，`turnSeconds` 是转向参数。完整条件、受损和倒车参数见 `unitProfile(unit)?.speeds`。

### 护甲、碾压和命中估算

```ts
import { armorProfile, crushMatchup, crushProfile, estimateDamage, weaponProfiles } from '@ra3-agent/sdk';

const shield = armorProfile({ kind: 'peacekeeper', alternateMode: true });
// shield?.damage.GUN 为 20，rear 为 500，均按百分比记录。
const miner = { typeId: 'AlliedMiner', overWater: true };
const levels = crushProfile(miner); // 水面碾压 1，抗压 20
const result = crushMatchup('guardian', 'peacekeeper'); // comparison 为 higher
const bomb = weaponProfiles({ kind: 'vindicator' }, miner)[0]?.damageParts[0];
const hit = bomb && estimateDamage(bomb, miner);
// 120 × 0.28，正面 33.6，侧面 35.28，背面约 36.96。未计爆炸衰减。
```

`armorProfile` 预览普通、缩小、飞行、举盾和掘地等护甲。可传 `armorCondition: 'SECONDARY_DAMAGE'` 等明确指定 XML 条件。没有状态时从常态开始，多个特殊条件同时命中且优先级未知时返回 `undefined`。所有绑定见 `unitProfile(unit)?.armors`。分类型承伤优先于 `default`，0 表示该类型承伤为零。

`crushProfile` 返回主动碾压 `crusherLevel`、抗压门槛 `crushableLevel` 和匹配条件。可用 `modelConditions: ['ATTACKING']` 预演掘地攻击。同一声明按原文顺序首个匹配，跨继承层冲突返回 `undefined`。`crushMatchup` 仅比较等级，结果为 `higher`、`equal` 或 `lower`。同级效果、接触、地形与速度需另查，速度门槛和碾压武器在 `crusher` 中。

`estimateDamage(part, target, options?)` 仅估算对同一目标筛选过的一个普通生命伤害分量。先用 `weaponProfiles` 处理攻击者加成和升级，再按目标、护甲及命中面计算。可传 `{ side: 'rear' }` 指定背击。未知方向时看 `hits.front/side/rear` 和 `min/max`，只有值确定时才给出 `damage`。方向区间仅覆盖正侧后差异，不含弹头落点、伤害衰减、多发命中或持续次数。

纳米装甲、反应装甲和黑洞装甲模式会带入对应属性修正。已知目标被标记时可传 `armorModifier: 'AttributeMod_TargetPainted'`。多项修正的叠加、缺失必要的敌我关系、AI 估值、治疗、冻结积累和百分比扣血均不返回普通伤害估算。查看单项目标倍率可用 `targetDamageMultiplier(part, target)`。

### 海军技能

从 `world.self.units.available` 取单位，核对 `unit.abilities` 和返回的动作。以下为原生模式下的提案写法。提交成功后仍需观察游戏效果，静态冷却时间不能证明当前技能就绪。

| 单位 | 写法 | 限制 |
| --- | --- | --- |
| 阿库拉潜艇 | `unit.useAbility('super_torpedoes')` | 超级鱼雷，无目标 |
| 长枪迷你潜艇 | `unit.useAbility('kamikaze', { type: 'unit', playerId, targetId })` | 只接受当前可见、可指定、存活、未驻载的敌方水面载具。需确认在水面且未飞行，潜艇还需明确 `submerged === false`。排除建筑和中立对象 |
| 海翼 | `unit.useAbility('transform')` | 观察后续形态、空中与潜航标志 |
| 电鳐快艇 | `unit.useAbility('tesla_nova')` | 仅在水上施放 |
| 薙刀巡洋舰 | `unit.useAbility('torpedo_spread')` | 扇形鱼雷，无目标 |
| 将军战舰 | `unit.useAbility('ramming_speed', { type: 'position', x, y, z })` | 当前地图已知的水面坐标 |
| 无畏级战舰 | `unit.setMode(true)` | 快速发射，传 `false` 恢复常规发射，需要本帧提供模式控制 |

### 三阵营武器查询

脚本可查询三阵营单位、建筑和可见敌军。传入本帧的 `WorldUnit`、建筑、`frame.observedUnits` 中的观察项或可控单位。也可以用十六进制 ID、目录短名或 EA 模板名模拟条件。

```ts
import { attackProfile, gameCatalog, weaponLoadout, weaponProfiles } from '@ra3-agent/sdk';

const mirage = attackProfile({ typeId: 'AlliedAntiVehicleVehicleTech3', veterancy: 3 });
// 三星换用基础射程 150 的光谱炮，再应用 1.25 倍加成。range 为 187.5。
const hammer = weaponProfiles(
  { typeId: 'SovietAntiVehicleVehicleTech1', weaponMode: '主炮', upgrades: ['Leech_V4RocketUpgrade'] },
  { targetKind: 'vehicle' },
);
// 主炮与缴获的 V4 分别为 0–150 和 200–500。
const turret = weaponProfiles({ typeId: 'JapanBaseDefense', weaponMode: '防空' }, { domain: 'air' });
// turret[0].range 为 300。
const slots = weaponLoadout('AlliedBaseDefense')?.slots ?? [];
const weapons = slots.map(slot => gameCatalog.weaponCatalog.weapons[slot.weapon]);
```

| 接口 | 用法 |
| --- | --- |
| `weaponLoadout(type)` | 查所有挂点、升级条件、星级上限和来源文件。`slots` 区分作战、支援和占位武器。`effects` 单列技能、死亡、碰撞等触发的武器。未知模板返回 `undefined`，已解析但无挂点返回空数组 |
| `weaponProfiles(unit, target?)` | 逐挂点返回满足已知条件的作战武器。不传目标时同时列出对地、对空等武器。可传目标对象，也可指定 `targetKind` 和 `domain`（`ground`、`air`、`water`、`submerged`）。仅传领域时，步兵、载具等细分限制仍需具体目标确认 |
| `attackProfile(unit, target?)` | 默认查询地面目标。射程上下限一致时返回共用范围和 `weapons` 明细。多种武器的伤害不合并。无适用武器或射程上下限不一致时返回 `undefined`，这时可逐项查 `weaponProfiles` |
| `gameCatalog.weaponCatalog` | 提供只读的 `loadouts`、`weapons`、`modifiers`、`sourceRevision` 和 `unmapped`。构建与运行均使用随附的 EA 数据快照 |

每个挂点的 `weapon` 保存基础参数。`clip` 为弹夹容量，0 表示无限。`timings` 按秒记录预热、发射、间隔和装填的最小与最大值。`rateOfFireMultiplier` 是射速倍率。计算每秒伤害还需要考虑装填方式、连射和命中。`damageParts` 分列爆炸半径、持续伤害、百分比扣血、次级伤害和 AI 估值（`estimate`）。`appliedModifiers` 列出命中效果，例如守护者指示器的普通或高科技增伤。

分量中的 `radius`、`minRadius`、`lineWidth`、`arcDegrees`、`atSelfPosition` 和 `radiusAffects` 描述作用范围、起点和波及对象。`damageTaperOff` 保留原始衰减参数，尚未校准距离曲线。`targetScalars` 保存目标倍率规则。`weapon.killsOwner` 表示另有自身摧毁效果。互斥升级和自毁效果不要累加到普通弹头。

快照有读数时提供 `veterancy`、`shrunk`、`weaponMode`、`noAttack`。被禁止攻击时不返回作战武器。已确认可开火的驻军使用驻军修正，标枪与苏联防空步兵的普通防空槽按 XML 不兼容条件排除。步兵战车和多功能炮塔靠乘员更换武器，未知载员模式不会回退为空载导弹。

没有读数时按基础形态估算。可用 `garrisoned`、`statuses`、`upgrades`、`modifiers` 显式预演 XML 条件。缴获武器、部分协议、即时弹药量、视野与几何等无法完整从快照获知。带 `scaleRangeByAmmo` 的武器返回标称射程。查询结果不能保证命中。

### 指定目标攻击

通过 `world.self.units.ofType('AlliedFighterAircraft')` 获取阿波罗。它只指定空中目标，包括飞机、确认飞行形态的变形单位、爆裂无人机和火箭天使。火箭天使保留 `infantry` 分类，变形载具保留 `vehicle` 分类，按 `airborne` 复核。16384 是下令距离上限，武器射程与实际开火需单独观察。旧的 `frame.aircraft` 仍只含维和轰炸机。

`attack` 指定一名己方单位和一个目标。`unitId` 使用己方控制 ID，`playerId` 为敌方玩家编号，`targetId` 为当帧目标的字符串 ID。必须指定 `targetType`。攻击单位时传 `unit`，从 `enemies` 取目标，跳过 `targetable === false` 的对象。指定建筑时传 `building`，从 `buildings` 中选择 `ownership === 'enemy'` 的对象，并检查 `directBuildingAttack`。

```ts
// 在 onStep(frame) 中为标枪选择一个允许攻击的敌方载具
const unit = frame.units.find(u => u.kind === 'javelin' && u.available);
if (unit && frame.capabilities.directAttack) {
  for (const enemy of frame.enemies) {
    if (enemy.targetKind !== 'vehicle' || !enemy.id || enemy.playerId === undefined) continue;
    const action = { type: 'attack', targetType: 'unit', unitId: unit.id, playerId: enemy.playerId, targetId: enemy.id } as const;
    if (!unitActionReason(frame, action)) return action;
  }
}
```

用 [`attackProfile(unit, target)`](#三阵营武器查询) 查询当前武器。下表列出已接入原生指定攻击的 8 种盟军单位。其余单位和建筑即使有武器也会返回 `orderRange: 0`。正数表示该模板的下令距离上限。能否实际下令还要用 `unitActionReason` 或 `canAttack` 核对目标类别、可见性、控制权与距离。

```ts
import { attackProfile } from '@ra3-agent/sdk';

// 模拟切换仅用于站位决策。发出 set_mode 后等下一帧确认，再指定目标。
const gun = attackProfile({ kind: 'guardian', veterancy: 3 });
const beam = attackProfile({ kind: 'guardian', veterancy: 3, alternateMode: true });
// gun?.range 为 187.5，gun?.damage 为 75。beam?.range 为 375，beam?.damage 为 0。
```

| 武器 | 普通至二星名义射程 | 三星名义射程 | 普通至二星下令距离 |
| --- | ---: | ---: | ---: |
| 守护者主炮 | 150 | 187.5 | 150 |
| 守护者目标指示器 | 300 | 375 | 300 |
| 标枪常规对地 / 对空 | 175 / 300 | 218.75 / 375 | 195 / 300 |
| 标枪激光锁定，地空共用 | 50–250 | 50–312.5 | 50–250 |
| 维和霰弹枪，举盾时停火 | 150 | 187.5 | 125 |
| 警犬撕咬 | 30 | 37.5 | 90 |
| 激流 ACV 机炮和水上鱼雷 | 150 | 187.5 | 150 |
| 空载步兵战车对地 / 对空 | 150 / 300 | 187.5 / 375 | 150 / 290 |
| 维和轰炸机 | 100 | 125 | 16384 |
| 阿波罗对空 | 10–200 | 10–250 | 16384 |

- `veterancy` 表示星级（0–3）。读取失败时缺省，按无加成估算。可晋升单位一星起伤害 ×1.25，二星增加生命，三星最大射程 ×1.25，`rateOfFireMultiplier` 为 1.2。`damage` 是单一普通弹头的名义伤害，未计护甲、指示增伤、弹数或命中率。复杂武器请查各挂点的 `damageParts`。守护者的激光只标记目标。
- 载具受到缩小光线影响时 `shrunk` 为真，射程和下令上限减半，伤害降至四分之一，射速加成增加 100 个百分点。例如三星守护者被缩小时，主炮射程 93.75，目标指示器射程 187.5。效果以当前帧为准。
- `minimumRange` 和 `range` 来自 EA XML。实际开火还受视野、目标尺寸、锁定时间等影响。`minimumOrderRange` 和 `orderRange` 用于下令。三星取基础下令上限与加成后射程中的较大值，警犬追击仍为 90，飞机出击仍为 16384。用 `attackProfile` 查询当前武器和目标对应的射程。演示维和、标枪、警犬仍为 160、225、90。
- 可切换时以 `alternateMode` 为准。只有 `weaponMode` 读数时也能判断当前武器，不能据此发出 `set_mode`。激光锁定最小距离内应恢复普通导弹。警犬只能攻击步兵。

原生模式还需要该单位的 `directAttack` 为真。缺少能力时可使用移动和姿态让游戏自动选敌。原生攻击进入玩家命令流后只报告 `submitted`，随即释放通道。快照无法归因伤害，策略不应等待 `confirmed`。对同一单位和目标的重复攻击限频 1.5 秒，允许期间撤离或改换目标。

提案前可调用 `unitActionReason(snapshot, action)`。返回 `undefined` 表示通过本帧预检。常见原因有 `stance_already_set`、`direct_attack_unsupported`、`target_unavailable`、`target_incompatible`、`target_out_of_range`、`return_unavailable`、`deployment_unavailable` 和 `yard_exists`。宿主仍会在最新帧复核，历史观测不能授权攻击。

### 选择盟军协议

在 Steam TUC 1.12 盟军单机遭遇战中，Bot 可以用一个协议点购买一项已开放的起始协议。SDK 提供 `alliedProtocols.advancedAeronautics`（先进航空学）、`highTechnology`（高科技）和 `surveillanceSweep`（侦察扫描）。每次只按当前快照提出候选。

```ts
import { alliedProtocols, Bot, selectProtocol, type Snapshot } from '@ra3-agent/sdk';

export default class AirSupport extends Bot {
  onStep(frame: Snapshot) {
    return selectProtocol(frame, alliedProtocols.advancedAeronautics);
  }
}
```

- `canSelectProtocol(frame, id)` 可单独预检。`selectProtocol(frame, id)` 返回 `{ type: 'select_protocol', protocolId: id }` 或 `undefined`。这是玩家指令，无需选中单位或建筑，不消耗资金。购买主动协议不会释放技能。
- `protocols` 中每项有 `id`、`name` 和 `state`。`selectableProtocols` 缺失表示本帧无法提供购买能力，空数组表示当前没有可选项或上一条申请还在等待确认。演示和离线模拟可能没有这些数据。
- 观察模式只预览。自动指挥时，宿主在提交前复核本局资格，`submitted` 后仅在本局后续快照读到目标协议才报告 `confirmed`。点数减少可能来自玩家另一次选择。等待期间仍可生产和指挥单位。结果未知时避免重复购买。

用 `protocolDetails(frame, id)` 查询目录、已选状态和能否购买或激活。演示中可用 `canActivateProtocol` 预检并返回 `activateProtocol(frame, alliedProtocols.surveillanceSweep)`。侦察扫描只模拟 12 秒冷却，不接受目标参数，不会揭开视野。原生激活暂未开放。

### 装甲工厂与二级盟军许可

使用配套的 Steam TUC 1.12 启动器和宿主。在 `frame.yards` 中找 `available` 且队列为空的建造场。它的 `clearance` 是可选字段，值为 `available` 时才可申请二级许可。缺失表示当前没有可用读数或申请入口。高科技协议消耗协议点，二级许可另从资金中支付 `clearanceCost`（1500）。

```ts
// 在 onStep(frame) 中提出一次申请，先从 SDK 导入 canAfford 和 clearanceCost。
const yard = frame.yards.find(y => y.available && !y.queue.length && y.clearance === 'available');
if (yard && frame.constructionComplete && canAfford(frame.economy, clearanceCost)) {
  return { type: 'upgrade_clearance', buildingId: yard.id } as const;
}
```

- 升级申请与建造、训练共用生产通道。收到 `confirmed` 时升级可能仍在进行。`researching` 期间，建造场有一项未知产品的占位队列，经济视图保守预留全部 1500。结果未知时宿主暂停本局后续升级申请，其他生产仍可继续。
- 即使建造场已显示 `unlocked`，也要等生产者的 `costs.guardian` 出现再下单。`productionCount` 统计本方拥有的车辆数、排队数和在途订单，拥有数可能包含被玩家接管的车。
- 用 `frame.vehicles ?? []` 获取激流 ACV 的两种形态（`riptide`）、导弹模式的多功能步兵战车（`ifv`）和守护者坦克（`guardian`）。检查 `available`、`manualUnits` 和 `unitActionReason`。车辆支持移动与已开放的姿态，驻兵改变武器的步兵战车和矿车不进入这个集合。
- 开放 `directAttack` 的三种车，普通主武器地面下令上限均为 150。仅步兵战车可指定空中形态载具和爆裂无人机。纯飞机分类目前仅向阿波罗开放。对有 `alternateMode` 的守护者发 `set_mode`，传 `alternate: true` 切换目标指示器，传 `false` 恢复主炮。按[当前武器与星级](#指定目标攻击)重新核对距离后单独指定目标，效果待实机观察。

### 空军基地和维和轰炸机

在 Steam TUC 1.12 使用同一版本的启动器和宿主。建造场开放 `airfield` 后可用 `BuildOrder` 建机场，生产列表开放 `vindicator` 后可用 `ProductionPlan` 训练轰炸机。用 `productionCount(frame, 'vindicator')` 统计已有、在训和已提交数量。

`frame.aircraft ?? []` 单独列出有控制信息的本地维和轰炸机，缺少读数时该字段可为空。飞机不进入 `frame.units`、步兵编组或地面寻路。先检查 `available` 和手动接管状态，再检查以下能力。

- `directAttack` 允许对当前可见且可指定的地面单位或建筑提出 `attack`。原生任务距离上限为 16384，实际投弹距离由游戏决定。变形载具的 `airborne === true` 表示已观察到飞行形态，缺省时无法单凭这个字段判断。宿主和启动器还会复核当前目标。
- `canReturn` 允许提出 `{ type: 'return_to_base', unitId: plane.id }`，由宿主调用本机的返回机场技能。当前无弹药读数。示例观察离场和回场，再以低空连续停留时间估算重装，实机效果待核对。

## 小队与策略

下面的 Bot 只调度现有成员。生产和开局组合见 [allied-baseline](../examples/allied-baseline/src/bot.ts)。

```ts
import { AlliedSquads, Bot, type ManagerRegistry, type Snapshot } from '@ra3-agent/sdk';

export default class TeamsBot extends Bot {
  private teams!: AlliedSquads;

  configureManagers(managers: ManagerRegistry) {
    this.teams = new AlliedSquads(managers.get('squad'), {
      defenseRadius: 700, launchSize: 4, retreatSize: 1, rallyRadius: 350,
      sortieMs: 90000, memoryMs: 15000,
      route: (unit, goal) => managers.get('path').nextStep(unit.position, goal),
      stopWhen: frame => frame.constructionComplete === true && !frame.yards.length,
    });
  }

  onStep(frame: Snapshot) { return this.teams.onStep(frame); }
  onEnd() { this.teams.stop(); }
}
```

- 自定义编组时，在 `configureManagers` 取出 `squad`，调用 `create('rescue', [{ id: 'lead', kind: 'peacekeeper', count: 2 }])`。从首帧开始调用 `assign('rescue', 'lead', unitId)` 或 `reinforce('rescue')`。一个控制 ID 同时只属于一队。用 `rally(id, point)` 或 `retreat(id, point)` 设目的地，返回 `movement(id, frame)` 生成本帧的移动候选。自定义路线返回 `unreachable` 时不发移动。原生坐标模式通过后续位置判断进展。
- `release(id, unitId)` 主动排除队员，`allowRecruitment(unitId)` 允许重新招募，`disband(id)` 解散整队。阵亡或完整名册确认缺席会空出位置，名册不完整或等待回执时保留成员。手动接管由宿主控制，`AgentRuntime.takeOver(matchId, unitId)` 后不再调度该单位，`returnControl(matchId, unitId)` 交还后下轮可重新招募。单独交还目前只有宿主 API，Bot 无法自行取消接管。
- `AlliedSquads` 按顺序补齐防守队（2 维和、2 标枪）、突击队（4 维和、2 标枪）、侦察队（1 警犬）。示例在 700 范围受威胁时协防，警犬回撤。突击队集结且至少 4 人时可出发，减至 1 人、超时或失去目标与目的地时回撤。可替换 `selectTarget`、`objective` 和 `route`。前者只能选本帧给出的目标。`ContactMemory.sightings` 提供带 `lastSeenAt` 的位置记录，超时或观测间隔达到 2500 毫秒时清理。停止条件成立时清空队伍和记录，解除后可重建。

## 地图与自动建造

在 Windows Steam TUC 1.12 盟军单机遭遇战中，用配套的桌面端和启动器，展开建造场并保持队列空闲。在「机器人 → 导入脚本」打开已编译的 `framework/examples/allied-baseline/dist/bot.cjs`，或导入用 [allied-baseline](../examples/allied-baseline/src/bot.ts) 模板创建的独立项目。在「对战中心」取消勾选自动指挥，核对开局候选后再启用。官方示例开局后会继续扩张和训练。若只想建三座建筑，可用以下独立 Bot。每次回执交给同一个建造计划，按当前对局的价格扣费。

```ts
import { Bot, opening, type CommandResult, type Snapshot } from '@ra3-agent/sdk';

export default class OpeningBot extends Bot {
  private readonly order = opening([
    { id: 'power', kind: 'power_plant' },
    { id: 'infantry', kind: 'barracks', requires: ['power'] },
    { id: 'ore', kind: 'refinery', requires: ['infantry'] },
  ]);

  onStep(snapshot: Snapshot) { return this.order.onStep(snapshot); }
  onCommandResult(result: CommandResult) { this.order.onCommandResult(result); }
}
```

`BuildOrder` 选址并检查预算后提出 `build`，队列就绪后自动提出 `place`。指定 `position` 时使用该坐标。玩家接管建造场期间，计划等待交还控制权。`allied-baseline` 的精炼厂扩张和补建也使用自动放置。请使用配套的新版启动器，旧版直接创建精炼厂时可能缺少停靠点。

**旧脚本迁移**　移除建造步骤的 `manualPlacement` 和运营策略的 `manualRefineryPlacement`，更新 SDK 后重新构建。桌面端已取消放置提示，旧脚本如果仍等待玩家操作，建造计划可能停在已就绪的队列上。

### 查询地形和资源

- `snapshot.terrain` 与 `world.map.terrain` 包含地图名、宽高、采样步长、行列数、高度与水位。地图按局异步加载，首帧和不支持的地图可能没有地形。高度为双线性插值，最后一行和一列对齐地图边缘。录制仅在首次取得或重新载入时写完整地形，后续 `reuseTerrain` 依赖同局前文。
- 用 `mapBounds(snapshot)` 取范围，`worldToMap(bounds, point)` 与 `mapToWorld` 在世界坐标与左上角为原点的 0–1 平面坐标之间转换。缺图时范围为 `undefined`。
- `terrainAt(snapshot, point)` 返回高度 `z` 和地表 `surface`。缺图或越界时高度为 `undefined`。缺水位或高度时地表为 `unknown`，其余位置按水位分为 `land` 和 `water`。
- `nextStep(from, target, terrain?, limit?)`、`managers.get('path').nextStep(from, target, limit?)` 和 `nextGroundStep` 使用同一套陆路估算，按高程、水位和坡度避开水面与陡坡。建筑和单位可能阻挡路线。缺图时只检查距离与范围限制，可能直接建议目标点。发令前检查 `capabilities.moveTo` 和终点。海空单位应按自身移动方式选点。
- `managers.get('resource').resources` 或 `resourceView(snapshot)` 提供 `self/allies/visibleEnemies` 建造场、`starts` 出生位、`enemyStarts` 候选位置和 `oreNodes`。出生槽号不代表玩家 ID。只在附近明确看到敌方基地时标为 visible_base，其他候选为 possible。缺少标注时相关字段为 undefined。
- `expansions(from)` 给出矿点、预计精炼厂中心、占用对象、陆路可达性、500 单位内已知威胁数和距离。水面标为 `unreachable`，其余为 `unknown`。优先未观测到占用、非水面、威胁少且近的地点。

**旧脚本迁移**　移除 `navigationGrid` 后，把 `nextStep` 的第三个参数改为 `frame.terrain` 或 `world.map.terrain`。格点转换函数和 `terrainAt(...).passability` 已移除，改用世界坐标查询地表，结合移动回执判断实际通行情况。修改源码后请重新构建机器人。

### 配置和恢复计划

- 步骤按数组顺序执行，`id` 唯一，`requires` 只引用前面的步骤。可指定 `yardId`、偏好位置 `near`、数量 `count`（1–128）或精确位置 `position: { x, y, z }`。精确位置每步一座。已有建筑只能匹配一次，同类多座可用 `count: 2` 或分成两个步骤。固定位置步骤同样必须有 `id`。
- `new BuildOrder(steps, reservedPlots)` 可传入预留地块 `{ kind, position }`。自动选址也会避让后续明确指定的位置。用 `order.candidates` 或 `placementCandidates(snapshot, yard.position, kind)` 检查各候选与淘汰原因。自动选择使用 450 世界单位范围（精炼厂放宽到 465）、估计占地、坡度、水面及已知建筑。按矿点朝向偏移 180 估计配对中心。参数仅供盟军开局筛选，最终由游戏验证。手填坐标使用步骤的 `position` 字段，需自行确认地形与矿点。
- `order.status` 提供步骤、序号、目标、状态和原因。`order.committed` 表示当前步骤有待确认指令或已入队。预算或科技不足、建造场失联、接管、无合适位置时等待，条件恢复后重新评估。默认在自动放置被明确拒绝后最多换点两次，未知结果不自动重发。确认入队后等待可放置状态。自动放置或显式指定坐标时，只有完整新快照在目标附近 75 单位内看到相应建筑才完成该次放置。
- 需要在连续三次拒绝后继续寻找厂址时，可在自动选址步骤传入 `placementRecovery: new PlacementRecovery()`。同一任务的后续计划复用这个实例，按对局、建造场和建筑类型记住被拒位置。原队列仍就绪时，最多再尝试三个新位置，每次间隔至少 1000 毫秒，排除距拒绝点不足 60 单位的位置和规划半径内有可见存活单位的位置。没有合适地点时等待，不消耗次数。控制模式下请转交每条回执，恢复阶段在收到回执前不会再提议放置。普通仲裁跳过允许重新评估，累计六次明确拒绝后停止。未入队的建造请求和指定坐标的步骤不走此流程。
- `placementCandidates` 返回世界坐标。地形采样网格用于计算高度并检查坡度和水面。SDK 暂无原生建造网格吸附，游戏仍校验放置是否合法。精炼厂落地后，矿车的停靠和卸货由游戏处理。
- 连续建造同类建筑时，上一座落地后，原建造场的旧记录可能多留几帧。此时计划显示 `waiting_for_queue`，旧记录消失后才继续。新计划仍可接管已有队列。原生盟军精炼厂在配对中心 25 单位内唯一匹配矿点时，Bridge 按矿点轴线朝向矿点放置。建筑确认只表示已落地，采矿还需核对矿车往返和实际收入。
- 自动选址要求唯一匹配矿点，缺失或冲突时 `inspectSite` 返回 `no_ore`。两个矿点同时命中同一厂址时，原生 Bridge 也会拒绝放置，避免误用建造场朝向。
- `cancel(id)` 跳过该步骤，依赖它的步骤等待。`resume(id)` 恢复计划。它们不撤销已发到游戏的订单。若已观测到队列后项目消失且建筑未落地，状态为 `waiting_for_queue`，原因为 `queue_disappeared`。核实已人工取消后，可先 cancel 再 resume 允许重新排队。

## 经济与持续生产

在盟军三座开局建筑完成后，可以把后续决策交给 `AlliedEconomy`。下例可独立接管已开局的基地。要从空建造场起步，参考[外部示例](../examples/allied-baseline/src/bot.ts)，先推进 `opening`，再交给运营计划。

```ts
import { AlliedEconomy, Bot, type Snapshot, type CommandResult } from '@ra3-agent/sdk';

export default class EconomyBot extends Bot {
  private readonly plan = new AlliedEconomy({
    minimumPower: 85, maxPowerPlants: 2, refineries: 2, warFactory: true,
    reserveCredits: 3000,
    units: [
      { kind: 'peacekeeper', count: 6, priority: 65 },
      { kind: 'javelin', count: 4, priority: 60 },
    ],
  });

  onStep(frame: Snapshot) { return this.plan.onStep(frame); }
  onCommandResult(result: CommandResult) { this.plan.onCommandResult(result); }
}
```

- `budget(frame.economy, reserve)` 和 `managers.get('economy').budget(reserve)` 返回余额、队列剩余费用、已提交未入队费用、预留、可用余额和电力余量。可用余额最低为 0，资金或费用不明时为 `null`。电力缺失时 `powerMargin` 为 `undefined`。用 `canAfford(frame.economy, cost, reserve)` 检查支出。
- 在途订单只计一次。宿主观察到入队后移除 `inFlight`，按目录价格和剩余进度向上取整估算队列费用，待放置建筑不再扣费。缺进度按全额预留。对局修正或采样误差可能使估值与实际扣款有差异。
- `new ProductionPlan(goals, reserveCredits)` 可单独使用。每种产品一个目标，按优先级从高到低选择可用空队列，同种产品优先价格低的生产者。每帧最多一个候选。调用 `pause()` 暂停新订单，`resume()` 恢复，已入队任务继续。组合计划用 `plan.production.pause()` 只暂停训练。
- 将训练回执传给 `plan.onCommandResult(result)`，使用 `AlliedEconomy` 时它会转给内部生产计划。`rejected` 或明确不可重试的 `skipped` 会排除本局该生产者与兵种的组合。计划先查同兵种的其他生产者，再按优先级检查其他兵种。普通仲裁跳过和暂时未发送不会排除组合。`submitted` 和 `unknown` 等待对应回执，切局时重置。
- `productionCount(frame, kind)` 或 `managers.get('production').count(kind)` 返回 `owned`、`queued`、`submitted`、`total` 和 `complete`。包括维和步兵和标枪兵在内，统一从本地存活单位观测、生产队列和在途请求统计。队列未知时停止排产。队列消失而单位尚未出现时再等一个完整样本，取消或损失造成的缺口会重新计入目标。
- 可用电力低于 `minimumPower` 时优先补电，最多保有 `maxPowerPlants` 座。补电允许使用预留，已在建项目先完成放置。负电力时暂停新扩张和训练。丢失全部建造场后，如果完整快照确认发电量已覆盖用电量，仍可在预留资金范围内补员。建造场恢复后继续优先补电。
- `AlliedEconomy` 只为运营阶段的发电厂和装甲工厂启用上述换址恢复。看到目标建筑且原队列清空后重新核算缺口，补建期间再损失同类建筑也能继续规划。精炼厂仍按矿点配对，不为绕开拒绝偏移矿位。
- 精炼厂数为目标总数，受矿位和建造范围限制。装甲工厂需要精炼厂。以示例参数为例，工厂价格 2000，队列为空时余额需达到 5000。查看 `plan.status` 可区分 `waiting_for_funds`、`waiting_for_reserve` 和 `waiting_for_tech`。
- 在 Steam TUC 1.12，通过 `war_factory` 建造装甲工厂。训练营的 `engineer` 和重工的 `riptide`、`ifv`、`guardian` 仅在实际生产列表开放时参与训练规划。车辆指挥见[装甲工厂与二级盟军许可](#装甲工厂与二级盟军许可)。普通演示只能使用演示生产者提供的项目。

## 任务与指令调度

策略可返回单个 Action 或数组， `compose()` 顺序不变。需要多任务竞争时用 `ActionManager` 收集候选。下面的示例给补员任务预留 200 资金，并要求训练后至少余下 500。也可以把示例中的 `new ActionManager()` 换成 `configureManagers` 中的 `managers.get('action')`。

```ts
import { ActionManager, Bot, autoReinforcement, baseDefense, sentry,
  type Snapshot, type CommandResult } from '@ra3-agent/sdk';

export default class PatrolBot extends Bot {
  private tasks = new ActionManager()
    .add('defense', baseDefense(700), { priority: 100, ttlMs: 400 })
    .add('training', autoReinforcement({ peacekeeper: 6, javelin: 4 }, 0),
      { source: '补员', priority: 60, reserveCredits: 500 })
    .add('watch', sentry(), { priority: 30 })
    .reserve('training', 200);

  onStep(snapshot: Snapshot) {
    return this.tasks.onStep(snapshot);
  }

  onCommandResult(result: CommandResult) {
    return this.tasks.onCommandResult(result);
  }
}
```

- 每局使用稳定、唯一的任务 ID。单个动作也可用 `propose(snapshot, id, action, options)` 添加元数据。`source` 默认取 ID，`priority` 为 0–100 的整数，默认 50。`ttlMs` 为 1–1000 的整数，默认 1000。期限依据快照采样时间，在最新帧达到 `expiresAt` 时失效。
- `reserve(id, credits)` 为本管理器的任务划出预算，传 0 释放。其他任务的预留合计加上任务和行为两者中较高的 `reserveCredits` 构成最低余额。用 `actions.budget(snapshot, id)` 查看该任务自身配置与其他任务预留后的预算。训练和建造均按原帧与最新帧核对余额、剩余队列成本和新订单价格。预留不影响人工操作或管理器以外的独立候选。
- `cancel(id)` 停止生成该任务的候选并释放预留，未返回的异步计算结果也会被丢弃。已经交给宿主的请求仍由宿主确认。每帧重新计算候选，失效或被跳过的动作不会排队自动发送。
- 相同对象和动作参数只保留本轮排序最前的可用候选。普通数组固定按原顺序。带任务的候选按任务 ID 和对象轮转，每次连续可执行但未获选时加 10 分，上限 100。同分先看等待轮数，再按原顺序。其他单位等待确认时，有效候选保留原等待值且不加分。获选、缺席、被接管、暂停、切换模式和过期都会重置对应等待值。
- 对固定的 N 个持续可用、互不重复的任务与对象组合，每组合每轮一个动作，最迟在 10 + N 个有效决策轮内获选。这个界限不包含未决回执、手动接管、连续失效、缺钱或队列占用的轮次。优先级 100 的任务也参与轮转。

### 确认与重试

| 回执 | 处理 |
| --- | --- |
| `skipped` | 通过 `reason` 区分未获选、重复、过期、不可用和发送失败。明确未发送且原因暂时可恢复、仍有重试次数时，`retryable` 为 true |
| `submitted` | 原生攻击、返航、通用技能、出售和演示取消队列项在提交后释放通道，脚本应自行控制重复频率。其余动作等待后续观测确认 |
| `confirmed` | 确认效果，解除占用并清除该动作的失败计数 |
| `rejected` | 默认停止该任务相同参数的重试。仅当 `retryable` 为 true 时可重新评估后再提案 |
| `unknown` | 对仅报告提交的动作，结果不明时先核对状态，避免重复下单。可确认的动作等待迟到确认。展开窗口为 12000 毫秒，坐标移动为 5000 毫秒，其余为 3500 毫秒。超时原因是 `observation_timeout`。已提交的移动按上文受阻规则处理。放置超时只限制原建造场，其他单位或生产订单仍按各自通道保护 |

**已付款建筑的放置超时。** 收到 `place` 的 `submitted` 后仍未观察到落地，宿主在超时后释放其他生产建筑。原建造场唯一的同一笔就绪订单持续可见至少 1000 毫秒、没有观察到落地时，脚本可以为该订单另选一次位置，距原位置至少 60。重新检查 `yard.available`、队首类型、就绪状态和选址，沿用原订单，不要再次购买。只收到 `unknown`、缺少提交证据时禁止换址。宿主不自动重发。队列确认清空或换单后，原建造场恢复常规检查。

通道忙、队列变化或已满、快照变化或暂不可用等可确认未发送的临时失败允许最多两次重试。最后一次重试仍失败时，Bot 和录制都会收到 `retryable: false`，可改选其他生产者或调整方案。这与已提交移动的受阻重试分开计数。每次都必须由 Bot 重新提出并通过最新帧校验。同一任务相同动作参数共用次数。宿主只允许每份快照提交一条自动命令，待确认请求和结果未知的保护跨 Bot 重载保留。

仅对 `attack` 和 `return_to_base`，可在 `propose` 的选项里设置 `retryOnRejection: true`。当拒绝原因为 `command_rejected` 或 `target_unavailable` 时，宿主允许重新提案，与未发送的临时失败共用上述两次机会。此类任务收到 `submitted` 时清除失败计数。退避时间由 Bot 决定，每次重试前应确认攻击权限、目标可见性或返航条件。其他拒绝以及训练、建造和协议选择的行为不变。

### 查看调度记录

Electron 的 Agent 状态提供 `bot.trace`。其中 `sequence` 是决策输入帧，`validatedSequence` 是最终校验帧，`elapsedMs` 是 Bot 计算耗时。`candidates` 按原顺序列出动作、任务信息、基础优先级、等待轮数、得分、重试次数、是否获选及原因。可用候选 ID 关联 `bot.feedback` 中最近 32 条执行反馈和 `onCommandResult`。仅观察时获选代表预览，宿主不会发送或模拟执行回执。

外部 [allied-baseline](../examples/allied-baseline/src/bot.ts) 维持 6 名维和步兵和 4 名标枪兵。原生在扩张、步兵目标已满足且能保留 3000 资金时，通过独立的 `ProductionPlan` 补齐 1 条警犬。只需单独巡逻时也可用 `scout(route, { trainIfMissing: true })`。默认 `scout(route)` 仅使用现有警犬。

## 运行和回放

在 Electron「对战中心」勾选「开局自动录制」后点「准备对战」。只想看决策时，先取消勾选「开局自动指挥」。结束后可在「对战记录」查看原始决策，也可在独立项目中用新脚本重新计算。以下 PowerShell 命令中的文件名请换成实际录制路径。

```powershell
npm.cmd run build
npm.cmd --silent run replay -- session.jsonl.br
```

每个决策行保存实际的 Bot 输入和之前收到的命令结果。可选 `resetEvents` 记录基线重置。回放使用录制时的模式与结果，在本地重新计算候选动作，每次决策输出一行 JSON。新动作不会改变录制中的状态和历史反馈。回放会等待上一局的 `onEnd` 和子进程退出，清理失败会报告录制行号和对局 ID。

<a id="catalog-replay"></a>
### 保存和复用回放所需的游戏数据

每局或每个录制片段的首个输入会保存宿主 `catalogVersion`，包括数据格式、游戏版本、XML 修订和公开数据的 SHA-256 摘要。支持版本声明的 Bot 会在第一次仲裁时记录自己的 `botCatalogHash`。旧录制、旧脚本缺少相应字段时，SDK 命令继续复算，但无法确认缺失的版本。已知版本不一致时会提示是哪一方不同并停止复算，桌面仍可直接查看符合录制格式的历史决策。

在独立项目中用与录制时的桌面端配套的 SDK 导出数据，另存当时的 Bot 单文件。升级后可以显式加载这份数据复算。

```sh
npm exec --offline -- ra3-bot --export-catalog match.catalog.json
npm exec --offline -- ra3-bot dist/bot.cjs --replay match.jsonl --catalog match.catalog.json
```

导出不会覆盖已有文件。`--catalog` 只为离线复算选择宿主数据，不改变 Bot 随包携带的 SDK。目录内容、关联关系与类型集合会在启动时校验。若模板、生产类型或开局协议已不兼容，请使用与录制时的桌面端配套的 SDK 和当时的 Bot。摘要用于识别数据版本，不能证明文件来源。

### 对局边界

录制中的对局边界按宿主实际观测区分，均不用于自动判定胜负。

| 观测 | 录制与生命周期 |
| --- | --- |
| 返回加载或菜单，或直接读到其他对局 ID | 写入 `match_end`，交付剩余回执、`onGameEnd`、`onEnd`，再清理 Manager。实机结算和人工退局都可能进入加载状态 |
| 游戏进程消失、状态未知或对局缺少 ID | 写入 `match_interrupted`，原因分别为 `waiting_for_game`、`unknown`、`missing_match_id`。交付剩余回执并执行清理，不触发 `onGameEnd` |
| Launcher 暂时断线、同局快照过期或暂缺 | 暂停决策，不结束实例。下次有效输入重建事件基线 |
| 文件结束 | 允许在已配对的决策后结束片段。清理实例，不推断对局结果。缺少决策结果或直接切换对局 ID 时拒绝回放 |

每个决策行都必须紧跟匹配本局 ID 和序号的 `arbitration` 或 `discarded` 行。回放输出 `actions`、历史 `feedback` 和 `recordedCandidates`，用录制时的可用性检查结果重算调度及比对动作，`matchesRecording` 忽略计算耗时。失效帧给出 `discarded` 原因，不输出相符标记。修改策略后可据此定位首次分歧，后续历史反馈仍来自原局。

宿主只允许一个决策在运行。计算期间新快照合并到最新一份，超过一秒采样时间差的候选失效。首轮加载和决策合计限时三秒，后续每次限时一秒。暂停、切换模式、手动接管、观测过期或切局均使旧决策失效。

当前 npm 包版本为 0.1.0，宿主检查 `Bot.apiVersion === 2`。


<a id="offline"></a>
## 离线模拟和调试

在独立项目中运行下列命令。选择新的 JSONL 路径，模拟和回放都无需启动 Bridge。

```sh
npm install --offline
npm run build
npm exec --offline -- ra3-bot dist/bot.js --simulate normal.jsonl
npm exec --offline -- ra3-bot dist/bot.js --simulate faults.jsonl --faults
npm run replay -- normal.jsonl
```

也可用 `npm test` 编译并自动在用户目录保存模拟录制。批量测试用 `npm run benchmark -- suite.json`，把 `suite.json` 换成场景文件。`npm run replay -- normal.jsonl.br` 可直接重算压缩录制。

离线模拟输出 JSONL。转换已结束的录制时，在项目目录执行 `npm exec --offline -- ra3-bot --compress normal.jsonl`，会在同一目录生成 `normal.jsonl.br` 并保留原文件。若希望校验通过后删除原文件，在首次转换时追加 `--replace`。转换不会覆盖已有的压缩文件。

| 输入 | 适用范围 |
| --- | --- |
| Launcher `--demo` | 交互式菜单、加载、对局、训练、小队、过期和退局循环。无建造能力 |
| SDK `--simulate` | 固定平地、已展开建造场、两个矿点、3500 初始资金。每局 100 帧，每帧模拟 250 毫秒。建造和训练占用队列，精炼厂带来收入，电力由建筑计算。使用 SDK 的选址校验与宿主调度器，每帧最多模拟一个动作 |
| 追加 `--faults` | 首局跳过 30、31 帧并重置事件基线。第 32 帧起首次选中动作只给结果未知的回执。首局以观测中断结束，第二局重新创建 Bot 并按正常场景运行 |
| `--replay` | 按 JSONL 中的输入和历史回执重算，策略变化不会改变录制后续状态 |

模拟快照的 `source` 为 `demo`，`capabilities.canBuild` 为真。示例按能力选择建造流程。结束时两座精炼厂且至少五个单位记为 `goal_met`，否则记为 `goal_missed`。模拟只评估运营目标，没有完整敌军、战斗、寻路或真实游戏结算。故障注入模拟观测结果，不能验证 Windows 窗口探测。所有正常结束回调的胜负仍为 `unknown`。

### 绘图和耗时

```ts
import { Bot, draw, measure, type Snapshot } from '@ra3-agent/sdk';

export default class Inspector extends Bot {
  onStep(input: Snapshot) {
    const unit = measure(input, 'find-unit', () => input.units.find(u => u.available));
    if (!unit) return;
    const from = unit.position;
    const to = { x: from.x + 100, y: from.y };
    draw(input, { type: 'circle', center: from, radius: 60 });
    draw(input, { type: 'line', from, to });
    draw(input, { type: 'path', points: [from, to, { x: to.x, y: to.y + 100 }] });
    draw(input, { type: 'text', at: from, text: unit.id });
  }
}
```

`draw` 使用本帧世界坐标，每帧上限 64 项，路径最多 128 点，文字最多 80 字符。桌面「对局地图」中勾选「SDK 绘图」可见。默认采集 Manager 更新、onStep、compose 和 ActionManager 子行为耗时。用 `measure` 标记自定义的同步或异步逻辑，嵌套计时存在重叠，不应相加。耗时和图形不参与决策一致性比较。依赖更新见[桌面指南](../../apps/README.md#版本与依赖)。

# 开局、经济与调度

## 先选对计数口径

| 目标 | 实现 |
| --- | --- |
| 维持两种步兵总数 | `autoReinforcement({ peacekeeper: 6, javelin: 4 }, 500)`。按维和、标枪顺序尝试 |
| 需要优先级、警犬或替代训练营 | `new ProductionPlan(goals, reserveCredits)`。每种产品一个目标，按优先级找空队列 |
| 只训练 N 名，阵亡不补 | 像快攻模板那样按已确认入队的订单计数，按回执 `id` 去重，另管在途订单。维持存量的计划会补战损 |
| 自动扩张、补电和补员 | 在 `allied-baseline` 保留 `opening`、`AlliedEconomy` 和回执分流。优先调整策略参数 |

## 从目录选取其他单位

新版 SDK 的 `gameObject(type)` 接受模板名、ID 和旧短名。例如阿波罗为 `AlliedFighterAircraft`，可作为 `ProductionPlan` 目标。若需按特定建筑下单，用 `createWorld(frame).self.buildings.ofType('airfield').filter(b => b.canTrain('AlliedFighterAircraft')).first?.train('AlliedFighterAircraft')`。用 `productionCount` 限制数量。先看 `building.producer?.disabledReasons`、队列、预算和当前接管状态。训练已入队和单位已出厂分别检查。

批量训练用 `building.canTrain(kind, 5)` 和 `building.train(kind, 5)`。只接受 1 或 5，省略按单训处理。要求空队列，预留五份费用。一次请求最多接收五个，`confirmed` 表示看到同类产品入队，实际数量以在训和出厂情况为准。

建筑用 `building.construct(type, position)` 提出建造或放置，科技限制见 `building.yard?.disabledReasons`。查 `building.productionOption(type)?.requirements`，分开处理生产者就绪状态、缺失前置建筑列表和升级状态。字段缺失表示未提供。`building.upgradeClearance()` 仅能申请空闲盟军建造场的二级许可。用 `building.productionQueue` 看进度，原生项目没有可靠的作业 ID。仅演示队首可用 `pauseProduction(id)`、`resumeProduction(id)` 和 `cancelProduction(id)`，取消只确认提交。`activateProtocol` 仅支持演示中已选且可用的主动协议，侦察扫描只模拟冷却。

升阳十种核心按单位训练。可用 `coreFor('JapanPowerPlant')` 反查，再用 `productionCount(frame, core.kind)` 防止重复，已有 `core.deploysInto` 建筑时跳过。核心不在基地车列表中。抵达后用 `unit.deployCore()` 原地展开，需完整的本地名单和位置技能。部署中、接管或确认超时后等待核实。确认仅说明原核心消失且附近出现对应新建筑，完工与解锁另查。可训练单位的移动、姿态、模式、技能和指定攻击分别检查，已知模板不保证支持每种指令。

## 已有兵营时的补员示例

维持 4 名维和和 2 名标枪，标枪优先，至少保留 500。此 Bot 需要已有生产者。用[合成帧](testing.md)验证。

```ts
import { Bot, ProductionPlan, type CommandResult, type Snapshot } from '@ra3-agent/sdk';

export default class Reserves extends Bot {
  private readonly plan = new ProductionPlan([
    { kind: 'javelin', count: 2, priority: 75 },
    { kind: 'peacekeeper', count: 4, priority: 60 },
  ], 500);

  onStep(frame: Snapshot) {
    return this.plan.onStep(frame);
  }

  onCommandResult(result: CommandResult) {
    this.plan.onCommandResult(result);
  }
}
```

- `productionCount(frame, kind)` 给出 `owned`、`queued`、`submitted`、`total`、`complete`。`budget(frame.economy, reserve).available` 已扣剩余队列成本、在途费用和预留。`null` 表示不可可靠计算。手写排产还要看 `canTrain`、生产者 `available`、`costs[kind]`、队列和电力要求。`queue: null` 是未知，`[]` 才是空队列。
- 训练动作的 `buildingId` 用 `frame.producers` 的 ID。可训练项取决于当前建筑价目表。`engineer` 和 `riptide` 是可选产品，不能据此假设有移动控制句柄。
- 如果用户说“任何时候都保留预算”，核对开局、补电和其他任务。`AlliedEconomy` 的紧急补电可动用预留，`opening` 也有独立的支出。单个生产计划的预留仅约束该计划。

## 从基地车开始

1. 原生无建造场时，从 `frame.deployment` 选可用基地车，用 `unitActionReason` 验证 `{ type: 'deploy', unitId: vehicle.id }`。等后续帧出现建造场。离线模拟已展开。桌面演示通常无建造能力，走已有兵营逻辑。模拟也是 `source: 'demo'`，所以要看 `frame.capabilities.canBuild`。
2. 保留一份 `opening([{ id: 'power', kind: 'power_plant' }, { id: 'camp', kind: 'barracks', requires: ['power'] }, { id: 'ore', kind: 'refinery', requires: ['camp'] }])`。步骤 ID 唯一，只依赖前序步骤。同类多座可用 `count`。让 SDK 自动选址，手填 `position` 需要世界 XYZ 且每步一座。
3. 每帧调用 `order.onStep(frame)`。有动作就返回，没动作查 `order.status.state`、`stepId` 和 `reason`。只有 `complete` 才移交下一阶段。`build` 入队后等就绪，再 `place`，还需观察建筑落地与队列清空。队列消失时先核实，避免重复购买。
4. 用 `resourceView(frame).expansions(home)` 和 `order.candidates` 排查矿点占用、威胁、地形与建造范围。精炼厂依赖唯一矿点配对，勿任意偏移。落地后另查矿车往返与收入。
5. `AlliedEconomy` 的 `minimumPower` 是期望供电余量，`maxPowerPlants` 是电厂上限，`refineries` 是目标总数，`warFactory` 控制工厂，`units` 和 `reserveCredits` 控制补员。实际缺电时等待恢复。调整兵量后核对小队能否编满。

## 并发任务

- `compose(...behaviors)` 按顺序收集候选，`onStep` 异步。直接返回其 Promise 或先 `await`。用 `onCommandResult` 转发给组合的 `onCommandResult?.(result)`。按回执 ID 关联状态，不要在生成提案时计数。
- 需要优先级和轮转时用 `ActionManager.add(id, behavior, options)` 或 `propose(frame, id, action, options)`。ID 跨帧稳定，`priority` 取整数 0–100，`ttlMs` 取 1–1000。高优先级仍可能因等待补偿而让出机会。硬性互斥应在生成候选前判断。`propose` 会覆盖旧任务元数据，保留原计划的预算和回执路由。
- 每轮顺序是回执、事件、Manager 更新、`onStep`。`onEvent(event, world)` 用传入的 World，Manager 到 `onStep` 时才有当前帧。需要自定义查询时参照 `custom-manager` 的 `configureManagers` 和 `replace`。

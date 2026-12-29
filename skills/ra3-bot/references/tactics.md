# 移动、防守与编队

## 最小可运行防守脚本

在建造场 300 世界单位内出现可见威胁时，令最近的一名维和步兵原地固守。威胁解除后不再发令，已设姿态仍会保留。要召回步兵可用 `baseDefense(300)`，它会让非警犬单位靠近基地。

```ts
import { Bot, createWorld, unitActionReason, type Action, type Snapshot } from '@ra3-agent/sdk';

export default class Guard extends Bot {
  onStep(frame: Snapshot): Action | undefined {
    const world = createWorld(frame);
    const home = world.self.mainBase;
    if (!home || !world.enemies.units.filter(u => (u.health?.current ?? 1) > 0).withinDistance(home, 300).exists) return;
    const guard = world.self.units.ofType('peacekeeper').available
      .filter(u => u.control.stance === 'guard' && !frame.manualUnits?.includes(u.control.id))
      .closestTo(home);
    if (!guard) return;
    const action = { type: 'set_stance', stance: 'hold_ground', unitId: guard.control.id } as const;
    if (!unitActionReason(frame, action)) return action;
  }
}
```

- `available`、`exists`、`first`、`count` 是属性。`available` 代表本帧可提议操作，单位仍可能在行进。`control.id` 是控制句柄，观测 ID 可能不同或缺失。`mainBase` 要求恰好一个已观测建造场，找不到时等待或选明确的后备点。
- `healthPercentage` 在 0–1 之间，未知为 `undefined`。低血量撤退要先判已知。名册不全、驻留和丢失视野都可能导致对象消失。`enemy_lost` 只说明失去观测。原生模式缺少可靠的击杀和生产完成事件。
- `unitActionReason(frame, action)` 返回 `undefined` 才适合提议该单位动作。记录非空原因便于诊断。只构造动作不会执行，必须从 `onStep` 返回。

## 走到目标后再行动

1. 坐标用地图世界 XY。若需求是“从起点右移 100”，在控制模式记下起始单位和固定终点。每帧从当前单位重算偏移会把终点持续推远。
2. `movementFor(frame, unit, target)` 的第二个参数是 `frame.units` 中的单位或 World 的 `control`，返回动作或 `undefined`。它使用绝对坐标，缺少 `capabilities.moveTo` 时返回空。直接构造 `move` 必须填写 `target`。返回空也可能是正在移动或路径受阻。
3. 按实际距离 `Math.hypot(unit.position.x - target.x, unit.position.y - target.y) <= arrivalRadius` 判定到达。SDK 默认半径 30。检查 `unit.movement` 时先核对目标。`moving` 等待，`stuck` 允许受限重试，`failed` 改路或停止。手动接管时停止争用。
4. `mapBounds(frame)`、`terrainAt(frame, point)` 辅助选点。原生和演示地图均可能晚于首帧。检查 `frame.capabilities.moveTo`，地面单位可用 `nextStep(from, target, frame.terrain)` 估算下一步，结合回执与位置判断实际进度。`resourceView(frame).enemyStarts` 是候选出生位，侦察可用 `scout(route, { trainIfMissing: true })`。若经济模块已负责警犬，只传路线。

## 交战与小队

- 可控步兵为 `peacekeeper`、`javelin`、`attack_dog`。`set_stance` 可切换 `guard`、`aggressive`、`hold_ground`、`hold_fire`。新构建的 `set_mode` 用 `alternate: boolean`，仅在原生且单位有 `alternateMode` 读数时尝试，避免逐帧反复切换。
- 从本帧 `frame.enemies` 或 `frame.buildings` 中的敌方建筑选目标。检查 `capabilities.directAttack`，原生还查 `unit.directAttack`。候选形如 `{ type: 'attack', targetType: 'unit', unitId: unit.id, playerId: enemy.playerId, targetId: enemy.id }`，先收窄两个可选字段。建筑另需原生 `directBuildingAttack` 和 `targetType: 'building'`。用 `unitActionReason` 核对射程、存活和目标类型，警犬只能指定步兵。失去视野可往上次位置侦察，停止对旧 ID 点攻。原生接令后另看目标血量。
- 模板 `allied-baseline` 的 `configureManagers(registry: ManagerRegistry)` 里有 `new AlliedSquads(registry.get('squad'), policy)`。优先改 `defenseRadius`、`launchSize`、`retreatSize`、`selectTarget` 或 `objective`。每帧合并 `squads.onStep(frame)`，结束时 `squads.stop()`。先核对防守队占用名额和实际生产目标，避免突击队永远凑不齐。
- 自定义编组用 `registry.get('squad')`。每局 `create(id, roles)` 一次，每帧 `reinforce(id)`，`moveTo(id, point, frame)` 返回全队候选。撤退时先 `retreat(id, point)` 再取 `movement(id, frame)`。同一控制 ID 同时只能属于一队。
- 快攻模板优先读 `config.ts`。`production.ts` 处理累计训练，`scout.ts` 和 `intelligence.ts` 处理侦察，`squads.ts` 调度波次，`combat.ts`、`weapons.ts`、`evasion.ts` 处理交战和避让。改战术时保留现有回执与队列逻辑。

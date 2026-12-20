import { battleState } from '@/prototypes/battle/model';

type Point = [number, number];
export type Entity = {
  id: string;
  kind: 'unit' | 'building';
  name: string;
  health: number;
  status: string;
  position: Point;
  squad?: number;
};
export type Squad = { id: number; name: string; unit: string; count: number; task: string; position: Point };
export type Order = { squad: number; task: string };
export type Broadcast = { time: number; kind: '生产' | '消灭' | '建造' | '摧毁' | '占领' | '损失'; text: string };
export type Field = {
  funds: number;
  income: number;
  powerUsed: number;
  powerTotal: number;
  squads: Squad[];
  friendly: Entity[];
  enemy: Entity[];
  broadcasts: Broadcast[];
  receipts: number[];
};

export const firstFrame = 402;

export function tasksFor(squad: number): readonly string[] {
  if (squad === 4) return ['采集矿石', '回防基地', '原地集结'];
  return ['进攻中路', '回防基地', '原地集结', '侦察侧翼'];
}

function building(id: string, name: string, position: Point, status = '正常运转'): Entity {
  return { id, kind: 'building', name, position, status, health: 100 };
}

function enemyUnit(id: string, position: Point): Entity {
  return { id, kind: 'unit', name: '帝国武士', position, status: '中路推进', health: 100 };
}

function members(squads: Squad[]): Entity[] {
  return squads.flatMap(squad =>
    Array.from(
      { length: squad.count },
      (_, i): Entity => ({
        id: `group-${squad.id}-${i + 1}`,
        kind: 'unit',
        squad: squad.id,
        name: squad.unit,
        status: squad.task,
        health: i === 1 && squad.id === 1 ? 78 : 100,
        position: [squad.position[0] + (i % 4), squad.position[1] + Math.floor(i / 4)],
      }),
    ),
  );
}

export function initialField(): Field {
  const { funds, powerTotal, powerUsed, units } = battleState('observe').snapshot!;
  const names = ['突击组', '火力组', '侦察组', '采矿组'];
  const squads = units.map(({ name, ...unit }, i) => ({ ...unit, unit: name, id: i + 1, name: names[i] }));
  return {
    funds,
    powerTotal,
    powerUsed,
    income: 2400,
    receipts: Array(12).fill(200),
    squads,
    friendly: [
      ...members(squads),
      building('hq', '建造场', [16, 70]),
      building('plant', '发电厂', [13, 76]),
      building('camp', '训练营', [21, 69], '训练维和步兵'),
      building('mine', '精炼厂', [20, 76]),
    ],
    enemy: [
      enemyUnit('scout', [60, 46]),
      enemyUnit('guard', [63, 45]),
      enemyUnit('warrior', [65, 50]),
      { id: 'tank', kind: 'unit', name: '海啸坦克', health: 84, position: [72, 63], status: '侧翼巡逻' },
      building('outpost', '道场', [82, 27]),
      building('generator', '瞬息发电机', [79, 22]),
    ],
    broadcasts: [
      { time: 400, kind: '生产', text: '维和步兵完成训练，编入突击组' },
      { time: 393, kind: '消灭', text: '火力组消灭一名帝国武士' },
      { time: 382, kind: '建造', text: '西南矿区的精炼厂已建成' },
      { time: 373, kind: '损失', text: '侦察组在侧翼损失一只警犬' },
    ],
  };
}

export function applyOrder(field: Field, order: Order): Field {
  const target = field.squads.find(s => s.id === order.squad);
  if (!target || !tasksFor(target.id).includes(order.task)) return field;
  const squads = field.squads.map(s => (s === target ? { ...s, task: order.task } : s));
  return {
    ...field,
    squads,
    friendly: field.friendly.map(e => (e.squad === order.squad ? { ...e, status: order.task } : e)),
  };
}

// A repeatable minute of sample events. Vision changes alone never count as kills.
export function tickField(field: Field, time: number): Field {
  const elapsed = time - firstFrame;
  const next = { ...field };
  function report(kind: Broadcast['kind'], text: string) {
    next.broadcasts = [{ time, kind, text }, ...field.broadcasts.slice(0, 49)];
  }
  function reinforce(delta: number) {
    next.squads = field.squads.map(s => (s.id === 1 ? { ...s, count: s.count + delta } : s));
    next.friendly = [...members(next.squads), ...field.friendly.filter(e => e.kind === 'building')];
  }
  switch (elapsed % 60) {
    case 5:
      reinforce(1);
      next.funds -= 200;
      report('生产', '维和步兵完成训练，编入突击组');
      break;
    case 11:
      next.enemy = field.enemy.filter(e => e.id !== 'warrior');
      report('消灭', '中路一名帝国武士被消灭');
      break;
    case 17:
      next.friendly = [...field.friendly, building('extra-plant', '发电厂', [25, 73])];
      next.powerTotal += 50;
      next.funds -= 800;
      report('建造', '新发电厂投入使用，供电增加 50');
      break;
    case 23:
      next.friendly = [...field.friendly, building('oil', '油井', [35, 45], '已占领')];
      report('占领', '我方占领西侧油井');
      break;
    case 29:
      reinforce(-1);
      report('损失', '突击组损失一名维和步兵');
      break;
    case 35:
      next.enemy = field.enemy.filter(e => e.id !== 'outpost');
      report('摧毁', '敌方道场被摧毁');
      break;
    case 41:
      next.friendly = field.friendly.filter(e => e.id !== 'oil');
      report('损失', '西侧油井失守');
      break;
    case 47:
      next.enemy = [...field.enemy, enemyUnit('warrior', [65, 50])];
      report('生产', '敌方增援抵达中路，发现一名帝国武士');
      break;
    case 53:
      next.enemy = [...field.enemy, building('outpost', '道场', [82, 27])];
      report('建造', '侦察发现敌方重建道场');
      break;
    case 59:
      next.friendly = field.friendly.filter(e => e.id !== 'extra-plant');
      next.powerTotal -= 50;
      report('损失', '我方一座发电厂被摧毁，供电减少 50');
  }
  // Twelve five-second deposits measure gross income independently of spending.
  if (elapsed % 5 === 0) {
    const active = field.squads.find(s => s.id === 4)?.task === '采集矿石';
    const amount = (active ? 200 : 0) + (next.friendly.some(e => e.id === 'oil') ? 50 : 0);
    next.receipts = [...field.receipts.slice(1), amount];
    next.income = next.receipts.reduce((sum, value) => sum + value, 0);
    next.funds += amount;
  }
  if (next.receipts === field.receipts && next.broadcasts === field.broadcasts) return field;
  next.funds = Math.max(0, next.funds);
  return next;
}

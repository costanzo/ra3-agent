import { expect, it } from 'vitest';
import { applyOrder, firstFrame, initialField, tickField } from './simulation';

it('每五秒结算矿收和油井收入，近一分钟收入不扣训练和建造费用', () => {
  let field = initialField();
  const start = field.funds;
  for (let t = 1; t <= 60; t++) {
    field = tickField(field, firstFrame + t);
    const mining = Math.floor(t / 5) * 200;
    const oil = [25, 30, 35, 40].filter(time => time <= t).length * 50;
    const spent = (t >= 5 ? 200 : 0) + (t >= 17 ? 800 : 0);
    expect(field.funds, `第 ${t} 秒`).toBe(start + mining + oil - spent);
    expect(field.income).toBe(2400 + oil);
  }
});

it('采矿组回防后矿收逐笔移出一分钟窗口，仍收取油井收入，恢复采矿后重新入账', () => {
  let field = applyOrder(initialField(), { squad: 4, task: '回防基地' });
  for (let t = 1; t <= 60; t++) {
    field = tickField(field, firstFrame + t);
    if (t === 5) expect(field.income).toBe(2200);
  }
  expect(field.income).toBe(200);
  field = applyOrder(field, { squad: 4, task: '采集矿石' });
  for (let t = 61; t <= 65; t++) field = tickField(field, firstFrame + t);
  expect(field.income).toBe(400);
});

it('战报与编组、双方实体及供电同步变化，下一轮不会累积重复对象', () => {
  const start = initialField();
  let field = start;
  for (let t = 1; t <= 120; t++) {
    field = tickField(field, firstFrame + t);
    const turn = t % 60;
    for (const squad of field.squads) {
      expect(field.friendly.filter(unit => unit.squad === squad.id)).toHaveLength(squad.count);
    }
    expect(field.squads[0].count).toBe(start.squads[0].count + Number(turn >= 5 && turn < 29));
    expect(field.powerTotal).toBe(start.powerTotal + (turn >= 17 && turn < 59 ? 50 : 0));
    expect(field.friendly.some(unit => unit.name === '油井')).toBe(turn >= 23 && turn < 41);
    expect(field.enemy).toHaveLength(
      start.enemy.length - Number(turn >= 11 && turn < 47) - Number(turn >= 35 && turn < 53),
    );
    if (!turn) {
      expect(field.friendly).toEqual(start.friendly);
      expect(field.enemy).toEqual(expect.arrayContaining(start.enemy));
      const reports = field.broadcasts.slice(0, 10).reverse();
      expect(reports.map(e => e.kind)).toEqual([
        '生产',
        '消灭',
        '建造',
        '占领',
        '损失',
        '摧毁',
        '损失',
        '生产',
        '建造',
        '损失',
      ]);
      expect(reports.map(e => e.time - firstFrame - t + 60)).toEqual([5, 11, 17, 23, 29, 35, 41, 47, 53, 59]);
    }
  }
});

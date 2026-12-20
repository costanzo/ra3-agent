import { expect, it } from 'vitest';
import { reply } from './advice';
import { initialField } from './simulation';

it('用当前战场数据回答经济、兵力、可见敌情和编组任务', () => {
  const field = initialField();
  const ask = (text: string) => reply(text, field, 1).text;
  expect(ask('局势如何？')).toContain('22 个单位');
  expect(ask('我方兵力')).toContain('突击组 12');
  expect(ask('当前任务')).toContain(field.squads[0].task);
  expect(ask('经济状况')).toContain('2,400');
  expect(reply('电力如何', { ...field, powerTotal: 60 }, 1).text).toContain('缺口 20');
  expect(reply('敌方动向', { ...field, enemy: [] }, 1).text).toContain('没有敌方目标');
});

it('明确的组号或名称优先于当前选择，只返回提案', () => {
  const field = initialField();
  const before = structuredClone(field);
  expect(reply('让第 2 组回防', field, 1).order).toEqual({ squad: 2, task: '回防基地' });
  expect(reply('请让二组回防基地！', field, 1).order).toEqual({ squad: 2, task: '回防基地' });
  expect(reply('侦察组去侧翼', field, 1).order).toEqual({ squad: 3, task: '侦察侧翼' });
  expect(reply('进攻中路', field, 1).order).toEqual({ squad: 1, task: '进攻中路' });
  expect(reply('采集矿石', field, 4).order).toEqual({ squad: 4, task: '采集矿石' });
  expect(field).toEqual(before);
});

it('否定、疑问、复合指令、无效编组及不适用的任务不生成提案', () => {
  const field = initialField();
  for (const text of [
    '不要进攻',
    '能否让2组回防',
    '进攻中路？',
    '先侦察再进攻',
    '让12组回防',
    '让9组回防',
    '采矿',
    '4组进攻',
    '4组侦察',
  ]) {
    expect(reply(text, field, 1).order, text).toBeUndefined();
  }
  expect(reply('进攻', field, 0).order).toBeUndefined();
});

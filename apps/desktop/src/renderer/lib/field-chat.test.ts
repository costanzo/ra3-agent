import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Snapshot } from '../../feed';
import { emptyReport, type BattleGroup } from './battle-report';
import { fieldReply } from './field-chat';

const groups: BattleGroup[] = ['游隼二队', '鹰眼一队'].map((name, i) => ({
  id: 'group/' + i,
  name,
  task: '警戒',
  unit: '维和步兵',
  count: i + 1,
  members: [],
  memberIds: [],
}));
const snapshot: Snapshot = {
  matchId: 'm',
  freshness: 'fresh',
  capturedAt: new Date(0).toISOString(),
  sequence: 1,
  player: { id: 1, credits: 1000, power: { consumed: 120, generated: 100 } },
  unitCount: 3,
  units: [],
};
const ask = (query: string) => fieldReply(query, snapshot, emptyReport, groups, groups[0]);

test('模型模式下快捷问题和策略问题保留原文，明确指令和任务查询仍在本地处理', () => {
  const model = (query: string) => fieldReply(query, snapshot, emptyReport, groups, groups[0], true);
  for (const text of [
    '局势如何',
    '敌方动向',
    '经济状况',
    '如何反制敌方空军？',
    '1组应该回防吗？',
    '当前任务如何调整？',
  ]) {
    assert.deepEqual(model(text), { question: text });
  }
  for (const text of [
    '请让 ２ 组回防！',
    '坚守阵地',
    '3组固守',
    '当前任务',
    '第二编组的任务是什么？',
    '鹰眼一队在做什么',
  ]) {
    assert.deepEqual(model(text), ask(text));
  }
});

test('只根据明确编号、完整队名或当前选择起草单条指令', () => {
  assert.deepEqual(ask('请让 ２ 组回防！'), { group: groups[1], task: '回防基地' });
  assert.deepEqual(ask('第一编组的任务'), { answer: '游隼二队有 1 个单位，警戒。' });
  assert.deepEqual(ask('鹰眼一队停火'), { group: groups[1], task: '停止开火' });
  assert.deepEqual(ask('坚守阵地'), { group: groups[0], task: '坚守阵地' });
  assert.deepEqual(ask('第二编组当前任务'), { answer: '鹰眼一队有 2 个单位，警戒。' });
});

test('否定、提问、多条命令、歧义队号和未知组不能发起提案', () => {
  for (const query of [
    '不要回防',
    '能让1组回防吗？',
    '2组坚守阵地？',
    '1组回防，2组警戒',
    '1组和2组停止开火',
    '一队警戒',
    '3组固守',
    '0组固守',
    '攻击',
    '让所有人进攻',
    'constructor',
  ]) {
    assert.ok('answer' in ask(query), query);
  }
  assert.ok('answer' in fieldReply('固守', snapshot, emptyReport, []));
  assert.ok('answer' in fieldReply('鹰眼一队固守', snapshot, emptyReport, [groups[1], groups[1]], groups[0]));
});

test('问答只用已采样的资金净变化与当前可见敌军', () => {
  const unit = { typeId: 'tank', position: { x: 1, y: 2, z: 0 } };
  const current: Snapshot = {
    ...snapshot,
    enemies: [
      {
        playerId: 2,
        unitCount: 2,
        units: [
          { ...unit, name: '坦克', localVisibility: 'visible' },
          { ...unit, name: '装甲车', localVisibility: 'hidden' },
        ],
      },
    ],
  };
  assert.deepEqual(fieldReply('敌方动向', current, emptyReport, groups), {
    answer: '当前可见敌方 1 个单位。可见兵种有坦克。',
  });
  assert.deepEqual(fieldReply('经济状况', current, { ...emptyReport, windowSeconds: 7, netCredits: -50 }, groups), {
    answer: '当前资金 1,000。近 7 秒净变化 -50。用电 120，供电 100。',
  });
  assert.deepEqual(ask('敌人'), { answer: '暂无敌方观测数据。' });
});

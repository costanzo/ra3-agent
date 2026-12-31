import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BattleGroup } from './battle-report';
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
const ask = (query: string) => fieldReply(query, groups, groups[0]);

test('快捷问题和策略问题保留原文，明确指令和任务查询仍在本地处理', () => {
  for (const text of [
    '局势如何',
    '敌方动向',
    '经济状况',
    '如何反制敌方空军？',
    '1组应该回防吗？',
    '当前任务如何调整？',
  ]) {
    assert.deepEqual(ask(text), { question: text });
  }
  for (const text of [
    '请让 ２ 组回防！',
    '坚守阵地',
    '3组固守',
    '当前任务',
    '第二编组的任务是什么？',
    '鹰眼一队在做什么',
  ]) {
    assert.ok(!('question' in ask(text)));
  }
});

test('只根据明确编号、完整队名或当前选择起草单条指令', () => {
  assert.deepEqual(ask('请让 ２ 组回防！'), { group: groups[1], task: 'defend_base' });
  assert.deepEqual(ask('第一编组的任务'), { answer: '游隼二队有 1 个单位，警戒。' });
  assert.deepEqual(ask('鹰眼一队停火'), { group: groups[1], task: 'hold_fire' });
  assert.deepEqual(ask('坚守阵地'), { group: groups[0], task: 'hold_ground' });
  assert.deepEqual(ask('第二编组当前任务'), { answer: '鹰眼一队有 2 个单位，警戒。' });
});

test('手动数字编组按已保存的编号匹配，不会把当前选择误认为一组', () => {
  const manual = { ...groups[0], id: 'manual/0', slot: 0 };
  assert.deepEqual(fieldReply('让 0 组固守', [manual], manual), { group: manual, task: 'hold_ground' });
  assert.ok('answer' in fieldReply('让 1 组固守', [manual], manual));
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
    assert.ok(!('task' in ask(query)), query);
  }
  assert.ok('answer' in fieldReply('固守', []));
  assert.ok('answer' in fieldReply('鹰眼一队固守', [groups[1], groups[1]], groups[0]));
});

test('只回传提问原文，不把操作指令或当前编组查询交给模型', () => {
  assert.deepEqual(ask('  经济状况  '), { question: '经济状况' });
  assert.deepEqual(ask('当前任务'), { answer: '游隼二队有 1 个单位，警戒。' });
  assert.deepEqual(ask('3组固守'), { answer: '请先在地图或编组列表中选择目标。' });
});

test('English group requests require a single affirmative command', () => {
  assert.deepEqual(ask('Group 2 hold fire'), ask('第二组停火'));
  assert.deepEqual(ask('GROUP 1 defend base!'), { group: groups[0], task: 'defend_base' });
  for (const question of [
    'Do not hold fire',
    'Should group 1 guard?',
    'Group 2 hold fire?',
    'Group 1 guard and group 2 defend base',
    'Group 2 attack',
    'Group 3 guard',
  ]) {
    assert.ok(!('task' in ask(question)), question);
  }
});

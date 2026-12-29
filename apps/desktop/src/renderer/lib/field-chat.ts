import type { BattleGroup } from './battle-report';
import { tasks } from './field-order';

const orders: Record<string, string> = {
  回防: '回防基地',
  撤回基地: '回防基地',
  固守: '坚守阵地',
  停火: '停止开火',
  警戒: '警戒',
};
type Reply = { answer: string } | { group: BattleGroup; task: string } | { question: string };

// Parse only a single explicit instruction typed by the player. Never parse model output.
export function fieldReply(text: string, groups: BattleGroup[], selected?: BattleGroup): Reply {
  const query = text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/[。!]+$/, '');
  const command = query.replace(/^请?(?:让|派|命令)?/, '');
  // Screen numbers identify 组. A 队 suffix is part of the roster's stable callsign.
  const ordinal = command.match(/^第?(\d+|[一二三四五六七八九十])号?(?:编组|组)/);
  const named = groups.filter(g => command.startsWith(g.name));
  if (!ordinal && named.length > 1) return { answer: '匹配到多个编组，请用地图上的编号指定目标。' };
  const name = named.length === 1 ? named[0] : undefined;
  const number = ordinal && (Number(ordinal[1]) || '一二三四五六七八九十'.indexOf(ordinal[1]) + 1);
  const group = ordinal
    ? selected?.id.startsWith('manual/')
      ? groups.find(g => g.slot === number)
      : groups[Number(number) - 1]
    : (name ?? selected);
  const action = command.slice(ordinal?.[0].length ?? name?.name.length ?? 0);
  const task = tasks.find(t => t === action) ?? (Object.hasOwn(orders, action) ? orders[action] : undefined);
  if (task) return group ? { group, task } : { answer: '请先在地图或编组列表中选择目标。' };
  // Only the desktop knows the selected group's assignment. Don't match broad keywords
  // like “任务” in a strategy question when the model can answer it.
  const lookup = /^(?:的)?(?:当前编组|(?:当前|现在)?(?:任务(?:是什么)?|在做什么|在干什么))\??$/.test(action);
  if (!lookup) return { question: text.trim() };
  return {
    answer: group ? group.name + '有 ' + group.count + ' 个单位，' + group.task + '。' : '当前没有选中编组。',
  };
}

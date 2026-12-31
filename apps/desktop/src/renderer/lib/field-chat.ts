import { tr } from '../../i18n';
import type { BattleGroup } from './battle-report';
const orders = new Map(
  Object.entries({
    回防: 'defend_base',
    撤回基地: 'defend_base',
    回防基地: 'defend_base',
    固守: 'hold_ground',
    坚守阵地: 'hold_ground',
    侵略姿态: 'aggressive',
    停火: 'hold_fire',
    停止开火: 'hold_fire',
    警戒: 'guard',
    defendbase: 'defend_base',
    returntobase: 'defend_base',
    holdground: 'hold_ground',
    aggressive: 'aggressive',
    aggressivestance: 'aggressive',
    holdfire: 'hold_fire',
    guard: 'guard',
  }),
);
type Reply = { answer: string } | { group: BattleGroup; task: string } | { question: string };

// Parse only a single explicit instruction typed by the player. Never parse model output.
export function fieldReply(text: string, groups: BattleGroup[], selected?: BattleGroup): Reply {
  const query = text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/[。!]+$/, '');
  const command = query.replace(/^请?(?:让|派|命令)?/, '');
  // Screen numbers identify 组. A 队 suffix is part of the roster's stable callsign.
  const ordinal = command.match(/^group(\d+)/i) ?? command.match(/^第?(\d+|[一二三四五六七八九十])号?(?:编组|组)/);
  const named = groups.filter(g => command.toLowerCase().startsWith(g.name.replace(/\s/g, '').toLowerCase()));
  if (!ordinal && named.length > 1) return { answer: tr('groups.multipleGroupsMatchUseTheNumber') };
  const name = named.length === 1 ? named[0] : undefined;
  const number = ordinal && (Number(ordinal[1]) || '一二三四五六七八九十'.indexOf(ordinal[1]) + 1);
  const group = ordinal
    ? selected?.id.startsWith('manual/')
      ? groups.find(g => g.slot === number)
      : groups[Number(number) - 1]
    : (name ?? selected);
  const action = command.slice(ordinal?.[0].length ?? name?.name.replace(/\s/g, '').length ?? 0);
  const task = orders.get(action.toLowerCase());
  if (task) return group ? { group, task } : { answer: tr('groups.selectAGroupOnTheMap') };
  // Only the desktop knows the selected group's assignment. Don't match broad keywords
  // like “任务” in a strategy question when the model can answer it.
  const lookup = /^(?:的)?(?:当前编组|(?:当前|现在)?(?:任务(?:是什么)?|在做什么|在干什么))\??$/.test(action);
  if (!lookup && !/^(?:task|currenttask|status)\??$/i.test(action)) return { question: text.trim() };
  return {
    answer: group
      ? tr('groups.report', { name: group.name, count: group.count, task: group.task })
      : tr('groups.noGroupSelected'),
  };
}

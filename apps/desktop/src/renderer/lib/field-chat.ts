import type { Snapshot } from '../../feed';
import type { BattleGroup, BattleReport } from './battle-report';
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
export function fieldReply(
  text: string,
  snapshot: Snapshot,
  report: BattleReport,
  groups: BattleGroup[],
  selected?: BattleGroup,
  modelEnabled = false,
): Reply {
  const query = text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/[。!]+$/, '');
  const command = query.replace(/^请?(?:让|派|命令)?/, '');
  // Screen numbers identify 组. A 队 suffix is part of the roster's stable callsign.
  const ordinal = command.match(/^第?(\d+|[一二三四五六七八九十])号?(?:编组|组)/);
  const named = groups.filter(g => command.startsWith(g.name));
  const name = named.length === 1 ? named[0] : undefined;
  const number = ordinal && (Number(ordinal[1]) || '一二三四五六七八九十'.indexOf(ordinal[1]) + 1);
  const group = ordinal ? groups[Number(number) - 1] : (name ?? selected);
  const action = command.slice(ordinal?.[0].length ?? name?.name.length ?? 0);
  const task = tasks.find(t => t === action) ?? (Object.hasOwn(orders, action) ? orders[action] : undefined);
  if (task) return group ? { group, task } : { answer: '请先在地图或编组列表中选择目标。' };
  // Only the desktop knows the selected group's assignment. Don't match broad keywords
  // like “任务” in a strategy question when the model can answer it.
  const lookup = /^(?:的)?(?:当前编组|(?:当前|现在)?(?:任务(?:是什么)?|在做什么|在干什么))\??$/.test(action);
  if (modelEnabled && !lookup) return { question: text.trim() };
  if (lookup || /任务|在做|在干|干什么|当前编组/.test(query))
    return {
      answer: group ? group.name + '有 ' + group.count + ' 个单位，' + group.task + '。' : '当前没有选中编组。',
    };
  const { player, enemies, unitCount } = snapshot;
  const power = player.power;
  const supply = power ? '用电 ' + power.consumed + '，供电 ' + power.generated + '。' : '暂无电力数据。';
  if (/经济|资金|收入|电力|供电|多少钱/.test(query)) {
    const delta = report.netCredits;
    return {
      answer:
        (player.credits == null ? '暂无资金数据。' : '当前资金 ' + player.credits.toLocaleString('zh-CN') + '。') +
        (delta == null
          ? ''
          : '近 ' +
            report.windowSeconds +
            ' 秒净变化 ' +
            (delta > 0 ? '+' : '') +
            delta.toLocaleString('zh-CN') +
            '。') +
        supply,
    };
  }
  const visible = enemies?.flatMap(e => e.units.filter(u => u.localVisibility === 'visible'));
  const buildings = enemies?.flatMap(e => e.buildings?.filter(b => b.localVisibility === 'visible') ?? []);
  const hostile = visible
    ? '当前可见敌方 ' +
      visible.length +
      ' 个单位' +
      (enemies?.every(e => e.buildings) ? '、' + buildings?.length + ' 座建筑' : '') +
      '。'
    : '暂无敌方观测数据。';
  if (/敌|对方|对手/.test(query)) {
    const names = [...new Set(visible?.map(u => (u.name === '?' ? u.typeId : u.name)))];
    return { answer: hostile + (names.length ? '可见兵种有' + names.join('、') + '。' : '') };
  }
  if (/兵力|我方|部队|编组/.test(query))
    return { answer: '我方共 ' + unitCount + ' 个单位。' + groups.map(g => g.name + ' × ' + g.count).join('、') };
  if (/局势|战况|情况|态势|建议|如何/.test(query))
    return {
      answer:
        '我方 ' +
        unitCount +
        ' 个单位。' +
        hostile +
        supply +
        (power && power.consumed > power.generated ? '电力不足，建议优先补充供电。' : ''),
    };
  return { answer: '可以问「局势如何」「当前任务」，或选择编组后输入「坚守阵地」。' };
}

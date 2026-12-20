import { tasksFor, type Field, type Order } from './simulation';

const instructions: [RegExp, string][] = [
  [/^(?:进攻|攻击|推进)(?:中路)?$/, '进攻中路'],
  [/^(?:回防|撤回|返回)(?:基地)?$/, '回防基地'],
  [/^(?:原地)?集结$/, '原地集结'],
  [/^(?:去侧翼|侦察|侦查|侧翼侦察|侦察侧翼)$/, '侦察侧翼'],
  [/^(?:采矿|采集矿石)$/, '采集矿石'],
];

export function reply(text: string, field: Field, selected: number): { text: string; order?: Order } {
  const message = text
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[。.!]+$/, '');
  const request = message.replace(/^请?(?:让|派|命令|指挥)?/, '');
  const numbered = request.match(/^第?(\d+|[一二三四])号?(?:编组|小组|组|队)/);
  const named = field.squads.find(group => request.startsWith(group.name));
  const prefix = numbered?.[0] ?? named?.name ?? '';
  const id = numbered ? Number(numbered[1]) || '一二三四'.indexOf(numbered[1]) + 1 : (named?.id ?? selected);
  const squad = field.squads.find(group => group.id === id);

  // Only a complete, unambiguous imperative can produce a proposal.
  const action = request.slice(prefix.length).replace(/^(?:立即|马上)/, '');
  const task = instructions.find(([pattern]) => pattern.test(action))?.[1];
  if (task) {
    if (!squad?.count) return { text: '这个编组没有可调度的单位，请重新选择编组。' };
    if (!tasksFor(id).includes(task)) return { text: `${squad.name}可选任务为${tasksFor(id).join('、')}。` };
    return {
      text: `准备让${squad.name}的 ${squad.count} 个单位${task}。`,
      order: { squad: id, task },
    };
  }

  if (/任务|在做|在干|干什么|当前编组/.test(message)) {
    return {
      text: squad
        ? `${squad.name}有 ${squad.count} 个${squad.unit}，当前任务为${squad.task}。`
        : '请在地图或编组列表选择要查看的队伍。',
    };
  }
  const power = field.powerTotal - field.powerUsed;
  const electricity = power < 0 ? `电力缺口 ${-power}` : `电力余量 ${power}`;
  if (/经济|资金|收入|电力|供电|多少钱/.test(message)) {
    return {
      text: `当前资金 ${field.funds.toLocaleString('zh-CN')}，近一分钟收入 ${field.income.toLocaleString('zh-CN')}。${electricity}（已用 ${field.powerUsed}，供电 ${field.powerTotal}）。`,
    };
  }
  const enemies = field.enemy.filter(entity => entity.kind === 'unit');
  const visible = field.enemy.length
    ? `当前可见敌方 ${enemies.length} 个单位、${field.enemy.length - enemies.length} 座建筑。`
    : '目前视野内没有敌方目标。';
  if (/敌|对方|对手/.test(message)) {
    const types = [...new Set(enemies.map(unit => unit.name))];
    return { text: visible + (types.length ? `可见兵种有${types.join('、')}。` : '') };
  }
  const total = field.squads.reduce((count, group) => count + group.count, 0);
  if (/我方|兵力|部队|编组/.test(message)) {
    return {
      text: `我方共 ${total} 个单位。${field.squads.map(group => group.name + ' ' + group.count).join('、')}。`,
    };
  }
  if (/局势|战况|态势|情况|建议|如何/.test(message)) {
    return {
      text: `我方 ${total} 个单位，${electricity}。${visible}${power < 0 ? '建议先补充供电。' : '建议保持侧翼视野，保护矿区。'}`,
    };
  }
  return { text: '可以问我「局势如何」「经济状况」，或指定编组和任务，例如「让第 2 组回防」。' };
}

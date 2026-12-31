import { createCommandLabels, type CommandTerms } from '@runtime/command-labels';
import type { CommandEntry } from '../command-history';
import type { AgentStatus } from '../agent-api';
import { locale, tr } from './index';
import { englishGameName } from './game';
import type { Language } from './languages';

const english: CommandTerms = {
  move: 'Move',
  waypoints: 'Waypoints',
  stop: 'Stop',
  scatter: 'Scatter',
  formation: 'Formation move',
  group: 'Group order',
  attack: 'Attack',
  stance: 'Change stance',
  mode: 'Switch mode',
  deploy: 'Deploy ',
  deployCore: 'Deploy core',
  returnBase: 'Return to base',
  useAbility: 'Use ability',
  evacuate: 'Evacuate all',
  train: 'Train ',
  patrol: 'Patrol',
  plan: 'Planning mode',
  attackMove: 'Attack move',
  assault: 'Assault move',
  force: 'Force move',
  reverse: 'Reverse move',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  aggressive: 'Aggressive',
  guard: 'Guard',
  holdGround: 'Hold ground',
  holdFire: 'Hold fire',
  groupPrefix: 'Group · ',
  members: ' units · Other members ',
  separator: ', ',
  units: ' units · ',
  columns: ' columns · ',
  setStance: 'Set stance',
  unload: 'Unload',
  unitAction: 'Unit order',
  rally: 'Set rally point',
  upgrade: 'Upgrade to Heightened Clearance',
  production: 'production',
  pause: 'Pause ',
  resume: 'Resume ',
  cancel: 'Cancel ',
  sell: 'Sell',
  repair: 'Start repairs',
  stopRepair: 'Stop repairs',
  buildingAction: 'Building order',
  building: 'Building',
  unit: 'Unit',
  protocol: 'Protocol',
  select: 'Select ',
  activate: 'Activate ',
  activateProtocol: 'Activate protocol',
  alliedYard: 'Allied Construction Yard',
  factory: 'Production building',
  yard: 'Construction Yard',
  transport: 'Transport',
  garrison: 'Garrison',
  passengers: 'Passenger IDs ',
  deployYard: 'Deploy Construction Yard',
  startRepair: 'Start repairs',
  endRepair: 'Stop repairs',
  selectProtocol: 'Select protocol',
  to: ' to (',
  steps: ' steps',
  groupOf: ' · Group of ',
  unitCount: ' units',
  plus: ' and others · ',
  formationTo: ' units in formation to (',
  container: ' · Transport or garrison · ',
  alternate: 'Switch to alternate mode',
  normal: 'Restore primary mode',
  build: 'Build ',
  place: 'Place ',
  position: 'Target coordinates ',
  target: 'Target ID ',
  world: 'World coordinates ',
  switchTo: 'Switch to ',
  direction: (name: string) => 'Move ' + name,
};
const formatters = {
  'zh-CN': createCommandLabels(),
  'en-US': createCommandLabels(english, englishGameName, 'en-US'),
} satisfies Record<Language, ReturnType<typeof createCommandLabels>>;
export function orders(code: Language = locale()) {
  return formatters[code];
}

export function commandText(entry: CommandEntry) {
  return entry.translations?.[locale()] ?? entry;
}

type Bot = NonNullable<AgentStatus['bot']>;
export function plannedActions(bot: Bot) {
  const selected = bot.trace?.candidates.filter(c => c.selected).map(c => c.action);
  // A skipped dispatch can clear actions while its trace is still visible.
  const actions = selected?.length === bot.actions.length ? selected : undefined;
  const fallback = bot.actions;
  return () => {
    const texts = actions?.map(orders().describe) ?? fallback;
    return texts.length
      ? tr('common.plan') + ' ' + texts.join(tr('common.listSeparator'))
      : tr('common.noActionNeeded');
  };
}

// Older recordings carry the runtime's original decision reasons. Translate only
// known runtime values, keeping arbitrary task names and script logs verbatim.
const reasons = new Map(
  Object.entries({
    发送通道忙: 'Channel busy',
    等待其他单位指令确认: 'Waiting for another unit order to be confirmed',
    候选已过期: 'Candidate expired',
    已拒绝或重试次数用尽: 'Rejected or out of retries',
    重复指令: 'Duplicate order',
    等待补偿: 'Waiting time bonus',
    任务优先级: 'Task priority',
    候选顺序: 'Candidate order',
    同级轮转或顺序靠后: 'Lower in rotation or candidate order',
    优先级较低: 'Lower priority',
    对局或快照失效: 'Match or snapshot expired',
    建筑已接管: 'Building under manual control',
    单位已接管: 'Unit under manual control',
    决策已过期: 'Decision expired',
    已被接管: 'Under manual control',
    通道待确认或已停用: 'Channel awaiting confirmation or disabled',
    '快照、对象或预算不满足条件': 'Snapshot, target or budget requirements not met',
    通道不可用: 'Channel unavailable',
  }),
);
export function decisionReason(reason: string | undefined) {
  return reason && locale() === 'en-US' ? (reasons.get(reason) ?? englishGameName(reason)) : reason;
}
export function skippedActions(bot: Bot) {
  const candidates = bot.trace?.candidates;
  if (!candidates || locale() !== 'en-US') return bot.skipped;
  const zh = orders('zh-CN');
  const en = orders('en-US');
  const localized = new Map<string, string>();
  for (const row of candidates) {
    const reason = row.selected ? '发送通道忙' : row.reason;
    localized.set(zh.describe(row.action) + ' · ' + reason, en.describe(row.action) + ' · ' + decisionReason(reason));
  }
  return bot.skipped.map(item => localized.get(item) ?? item);
}

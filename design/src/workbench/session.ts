import { create } from 'zustand';
import { battleState, type Scene } from '@/prototypes/battle/model';
import type { Profile } from './bots/store';
import { useHistory, type MatchRecord } from './history/store';
import { reply } from './command/advice';
import { applyOrder, firstFrame, initialField, tickField, type Field, type Order } from './command/simulation';

type Mode = MatchRecord['mode'];
type Phase = Exclude<Scene, 'setup'>;
type Message = { time: number; from: '我' | '参谋'; text: string };
type Log = { time: number; kind: '状态' | '采集' | '指令'; text: string };
export type CommandState = {
  field: Field;
  selected: number;
  messages: Message[];
  draft: string;
  pending?: Order;
};
export type Session = Omit<MatchRecord, 'result'> & { phase: Phase; command: CommandState | null; logs: Log[] };

type State = {
  current: Session | null;
  start: (bot: string, profile: Profile, mode: Mode, modelName: string) => void;
  advance: (phase: Phase) => void;
  tick: () => void;
  select: (id: number) => void;
  edit: (draft: string) => void;
  ask: (text?: string) => void;
  cancel: () => void;
  confirm: () => void;
  finish: () => string | undefined;
};

const allowed: Record<Phase, readonly Phase[]> = {
  offline: ['menu'],
  menu: ['waiting'],
  waiting: ['observe'],
  observe: ['control', 'paused', 'stale'],
  control: ['paused', 'observe', 'stale'],
  paused: ['observe', 'stale'],
  stale: ['observe'],
};

export function clock(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

// Keep diagnostics in memory. Only state changes, orders and battlefield events go into replay.
function log(match: Session, kind: Log['kind'], text: string): Session {
  const event = { time: match.seconds, text };
  return {
    ...match,
    logs: [{ ...event, kind }, ...match.logs.slice(0, 199)],
    events: kind === '采集' ? match.events : [...match.events, event],
  };
}

function enter(match: Session): CommandState {
  const field = initialField();
  const advice =
    match.strategy === '激进'
      ? '建议集结步兵，沿中路推进。'
      : match.strategy === '保守'
        ? '建议回防矿区，掩护采矿车。'
        : '建议火力组掩护突击组，侦察组保持侧翼视野。';
  return {
    field,
    selected: 1,
    draft: '',
    messages: [{ time: firstFrame, from: '参谋', text: '中路发现 3 名帝国武士，东侧有 1 辆海啸坦克。' + advice }],
  };
}

function discardOrder(command: CommandState, time: number): CommandState {
  if (!command.pending) return command;
  return {
    ...command,
    pending: undefined,
    messages: [...command.messages, { time, from: '参谋', text: '已取消指令。' }],
  };
}

export const useSession = create<State>((set, get) => ({
  current: null,
  start(bot, profile, mode, modelName) {
    if (get().current) return;
    const phase = mode === 'demo' ? 'menu' : 'offline';
    set({
      current: log(
        {
          id: crypto.randomUUID(),
          startedAt: Date.now(),
          bot,
          profile: profile.name,
          reserve: profile.reserve,
          strategy: profile.strategy,
          version: profile.version,
          modelName,
          phase,
          mode,
          map: '无限岛',
          seconds: 0,
          events: [],
          logs: [],
          command: null,
        },
        '状态',
        battleState(phase).status,
      ),
    });
  },
  advance(phase) {
    const match = get().current;
    if (!match || !allowed[match.phase].includes(phase)) return;
    const entering = match.phase === 'waiting';
    const seconds = entering ? firstFrame : match.seconds + (match.command ? 0 : 1);
    let command = entering ? enter(match) : match.command;
    if (command && (phase === 'stale' || phase === 'paused' || match.phase === 'control'))
      command = discardOrder(command, seconds);
    const text = entering
      ? '已收到战场快照，机器人仅观察'
      : match.phase === 'stale'
        ? '快照已恢复，机器人仅观察'
        : battleState(phase).status;
    set({ current: log({ ...match, command, phase, seconds }, '状态', text) });
  },
  tick() {
    const match = get().current;
    if (!match?.command || match.phase === 'stale') return;
    const seconds = match.seconds + 1;
    const { field: previous } = match.command;
    const field = tickField(previous, seconds);
    let current = { ...match, seconds };
    if (field !== previous) {
      current.command = { ...match.command, field };
      if (field.broadcasts !== previous.broadcasts)
        current.events = [...match.events, { time: seconds, text: field.broadcasts[0].text }];
    }
    if ((seconds - firstFrame) % 5 === 0) {
      const status = match.phase === 'control' ? '自动指挥中' : match.phase === 'paused' ? '机器人已暂停' : '仅观察';
      current = log(
        current,
        '采集',
        status + '，同步我方 ' + field.friendly.length + ' 个对象，可见敌方 ' + field.enemy.length + ' 个对象',
      );
    }
    set({ current });
  },
  select(id) {
    const current = get().current;
    if (!current?.command) return;
    const { command } = current;
    if (id === command.selected || !command.field.squads.some(s => s.id === id)) return;
    set({ current: { ...current, command: { ...discardOrder(command, current.seconds), selected: id } } });
  },
  edit(draft) {
    const current = get().current;
    if (current?.command) set({ current: { ...current, command: { ...current.command, draft } } });
  },
  ask(text) {
    const current = get().current;
    if (!current?.command || current.phase === 'stale') return;
    const { command, seconds: time } = current;
    const question = (text ?? command.draft).trim();
    if (!question) return;
    const { text: answer, order } = reply(question, command.field, command.selected);
    const messages: Message[] = [
      ...command.messages,
      { time, from: '我', text: question },
      { time, from: '参谋', text: answer },
    ];
    set({
      current: {
        ...current,
        command: {
          ...command,
          draft: text === undefined ? '' : command.draft,
          selected: order?.squad ?? command.selected,
          pending: order,
          messages,
        },
      },
    });
  },
  cancel() {
    const current = get().current;
    if (!current?.command?.pending) return;
    set({ current: { ...current, command: discardOrder(current.command, current.seconds) } });
  },
  confirm() {
    const current = get().current;
    if (current?.phase !== 'control' || !current.command?.pending) return;
    const command = current.command;
    const order = current.command.pending;
    const squad = command.field.squads.find(s => s.id === order.squad);
    if (!squad?.count || squad.id !== command.selected) return;
    const field = applyOrder(command.field, order);
    if (field === command.field) return;
    const text = '已向' + squad.name + '下达「' + order.task + '」指令。';
    const messages: Message[] = [...command.messages, { time: current.seconds, from: '参谋', text }];
    set({ current: log({ ...current, command: { ...command, field, pending: undefined, messages } }, '指令', text) });
  },
  finish() {
    const match = get().current;
    set({ current: null });
    if (!match?.command) return;
    const { phase, command, logs, ...record } = match;
    const seconds = record.seconds + 1;
    useHistory
      .getState()
      .add({ ...record, seconds, result: '已结束', events: [...record.events, { time: seconds, text: '结束对局' }] });
    return record.id;
  },
}));

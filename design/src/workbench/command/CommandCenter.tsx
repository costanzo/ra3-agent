import { useRef } from 'react';
import {
  Banknote,
  Building2,
  Clock3,
  Flag,
  HardHat,
  Map as MapIcon,
  Radio,
  ShieldMinus,
  Swords,
  Target,
  TrendingUp,
  Users,
  UserPlus,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { clock, useSession, type CommandState, type Session } from '../session';
import { tasksFor, type Field, type Broadcast } from './simulation';
import { TacticalMap } from './TacticalMap';
import { Advisor } from './Advisor';
import styles from './command.module.css';

export function Resources({ map, seconds, field }: { map: string; seconds: number; field: Field }) {
  const units = field.friendly.filter(e => e.kind === 'unit').length;
  return (
    <div className={styles.resources}>
      <div className="flex items-center gap-3">
        <h1 className="inline-flex items-center gap-2 text-lg font-semibold">
          <MapIcon />
          {map}
        </h1>
        <time className="inline-flex items-center gap-1.5 text-muted-foreground">
          <Clock3 />
          {clock(seconds)}
        </time>
      </div>
      <dl>
        <div>
          <dt>
            <Banknote />
            资金
          </dt>
          <dd>{field.funds.toLocaleString('zh-CN')}</dd>
        </div>
        <div title="最近 60 秒总入账">
          <dt>
            <TrendingUp />
            每分钟收入
          </dt>
          <dd className="text-primary">+{field.income.toLocaleString('zh-CN')}</dd>
        </div>
        <div title="已用电力 / 总供电">
          <dt>
            <Zap />
            电力
          </dt>
          <dd>
            {field.powerUsed}
            <span className="text-sm font-normal text-muted-foreground"> / {field.powerTotal}</span>
          </dd>
        </div>
        <div>
          <dt>
            <Users />
            单位
          </dt>
          <dd>{units}</dd>
        </div>
        <div>
          <dt>
            <Building2 />
            建筑
          </dt>
          <dd>{field.friendly.length - units}</dd>
        </div>
      </dl>
    </div>
  );
}

const icons = { 生产: UserPlus, 消灭: Swords, 建造: HardHat, 摧毁: Target, 占领: Flag, 损失: ShieldMinus };

function Broadcasts({ items }: { items: Broadcast[] }) {
  return (
    <section aria-label="战场播报" className={styles.broadcasts}>
      <h2 className={styles.heading}>
        <Radio className="size-4 text-primary" />
        战场播报
      </h2>
      <ol aria-live="polite" aria-relevant="additions" tabIndex={0} aria-label="最新事件">
        {items.map(({ time, kind, text }) => {
          const Icon = icons[kind];
          return (
            <li key={time}>
              <time className="subtle">{clock(time)}</time>
              <span
                className={
                  'inline-flex items-center gap-2 whitespace-nowrap text-[13px] ' +
                  (kind === '损失' ? 'text-warning' : 'text-primary')
                }
              >
                <Icon className="size-4" />
                {kind}
              </span>
              <span>{text}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function CommandCenter({ command, phase }: { command: CommandState; phase: Session['phase'] }) {
  const { field, selected } = command;
  const select = useSession(state => state.select);
  const ask = useSession(state => state.ask);
  const active = field.squads.find(group => group.id === selected)!;
  const advisor = useRef<HTMLElement>(null);
  function showAdvisor() {
    if (window.matchMedia('(max-width: 959px), (max-height: 679px)').matches)
      advisor.current?.scrollIntoView({ block: 'center' });
  }
  return (
    <div className={styles.center}>
      <TacticalMap field={field} selected={selected} select={select} />
      <section aria-label="我方编组" className={styles.squads}>
        <h2 className={styles.heading}>
          我方编组
          <button className={styles.jump} onClick={showAdvisor}>
            查看参谋
          </button>
        </h2>
        <div className={styles.roster}>
          {field.squads.map(({ id, name, count, unit, task }) => (
            <button key={id} aria-pressed={id === selected} onClick={() => select(id)}>
              <span className={styles.index}>{id}</span>
              <span className="flex flex-col gap-0.5">
                <strong className="font-semibold">{name}</strong>
                <span className="text-[13px] text-muted-foreground">
                  {unit} × {count}
                </span>
              </span>
              <span className="ml-auto text-[13px]">{task}</span>
            </button>
          ))}
        </div>
        <div role="group" aria-label={active.name + '指令'} className={styles.tasks}>
          {tasksFor(selected).map(task => (
            <Button
              key={task}
              variant="outline"
              size="sm"
              disabled={phase === 'stale' || active.task === task}
              onClick={() => {
                ask(active.name + task);
                showAdvisor();
              }}
            >
              {task}
            </Button>
          ))}
        </div>
      </section>
      <Broadcasts items={field.broadcasts} />
      <Advisor panel={advisor} command={command} phase={phase} />
    </div>
  );
}

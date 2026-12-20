import { useState } from 'react';
import { AlertTriangle, Bot, Check, CircleDollarSign, Clock3, Eye, Pause, Play, Radio, Users, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { BattleState, BotId, Scene, Snapshot } from './model';
import { Battlefield } from './Battlefield';
import styles from './battle.module.css';

type BotOption = { id: BotId; name: string; description: string };
type Props = {
  layout: 'map' | 'units';
  scene: Scene;
  state: BattleState;
  bot: BotOption;
  bots: readonly BotOption[];
  selectBot: (id: BotId) => void;
  act: (scene: Scene) => void;
};

function Actions({ state, act, scene }: Pick<Props, 'state' | 'act' | 'scene'>) {
  const [primary, ...others] = state.actions;
  const Icon = primary.to === 'paused' ? Pause : primary.to === 'observe' ? Eye : Play;

  return (
    <div className={styles.actions}>
      <Button data-action="primary" className="grow font-semibold" onClick={() => act(primary.to)}>
        <Icon aria-hidden /> {primary.label}
      </Button>
      {others.map(action => (
        <Button
          key={action.to}
          variant={action.to === 'setup' ? 'ghost' : 'outline'}
          size="sm"
          className={cn('h-10', scene === 'control' && 'px-2')}
          onClick={() => act(action.to)}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}

function Setup({ state, scene, bot, bots, selectBot, act }: Props) {
  return (
    <section className={styles.setup}>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{scene === 'setup' ? '机器人对战' : state.status}</h1>
        <span className="text-[13px] text-muted-foreground">模拟场景</span>
      </div>
      {scene === 'setup' ? (
        <fieldset className="mt-8 grid gap-3">
          <legend className="mb-3 text-sm text-muted-foreground">选择机器人</legend>
          {bots.map(item => (
            <label key={item.id} className={styles.option}>
              <input
                type="radio"
                className="sr-only"
                name="bot"
                value={item.id}
                checked={item.id === bot.id}
                onChange={() => selectBot(item.id)}
              />
              <span className="grid gap-1">
                <strong className="text-base font-semibold">{item.name}</strong>
                <span className="text-sm text-muted-foreground">{item.description}</span>
              </span>
              <Check aria-hidden className={cn('size-5 text-primary', item.id !== bot.id && 'invisible')} />
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="mt-6 flex items-center gap-2 text-base font-medium">
          <Bot className="size-5" />
          {bot.name}
        </p>
      )}
      <p
        role="status"
        className={cn('mt-5 mb-6 leading-6', scene === 'offline' ? 'text-warning' : 'text-muted-foreground')}
      >
        {state.hint}
      </p>
      <Actions state={state} act={act} scene={scene} />
    </section>
  );
}

export function Roster({
  snapshot,
  selected,
  select,
}: {
  snapshot: Snapshot;
  selected: number;
  select: (index: number) => void;
}) {
  return (
    <section className={styles.roster}>
      <h2 className="mb-3 text-[17px] font-semibold">我方部队</h2>
      <Table aria-label="我方部队">
        <TableHeader>
          <TableRow className="text-[13px] hover:bg-transparent">
            <TableHead>单位</TableHead>
            <TableHead className="text-right">数量</TableHead>
            <TableHead className="text-right">当前任务</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {snapshot.units.map((unit, i) => (
            <TableRow key={unit.name} data-state={selected === i ? 'selected' : undefined}>
              <TableCell>
                <button
                  className={cn('flex items-center gap-2 text-left', selected === i && 'text-primary')}
                  aria-pressed={selected === i}
                  onClick={() => select(i)}
                  title={'定位' + unit.name}
                >
                  <span className={styles.index}>{i + 1}</span>
                  {unit.name}
                </button>
              </TableCell>
              <TableCell className="text-right font-medium">{unit.count}</TableCell>
              <TableCell className="text-right text-muted-foreground">{unit.task}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

export function Summary({ snapshot, stale }: { snapshot: Snapshot; stale: boolean }) {
  return (
    <header className={styles.summary}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h1 className="text-[28px] font-semibold tracking-tight">{snapshot.map}</h1>
        <span className="flex items-center gap-1.5 font-medium">
          <Clock3 className="size-4 text-muted-foreground" />
          {snapshot.time}
        </span>
        <span className={cn('text-[13px]', stale ? 'text-warning' : 'text-muted-foreground')}>
          {stale ? '模拟对局 · 上次快照' : '模拟对局'}
        </span>
      </div>
      <dl className={styles.resources}>
        <div>
          <dt>
            <CircleDollarSign />
            资金
          </dt>
          <dd>{snapshot.funds.toLocaleString('zh-CN')}</dd>
        </div>
        <div>
          <dt>
            <Zap />
            电力
          </dt>
          <dd className={snapshot.powerUsed > snapshot.powerTotal ? 'text-warning' : ''}>
            {snapshot.powerUsed}
            <span className="text-sm text-muted-foreground"> / {snapshot.powerTotal}</span>
          </dd>
        </div>
        <div>
          <dt>
            <Users />
            单位
          </dt>
          <dd>{snapshot.units.reduce((sum, unit) => sum + unit.count, 0)}</dd>
        </div>
      </dl>
    </header>
  );
}

function Match({ state, scene, bot, layout, act, snapshot }: Props & { snapshot: Snapshot }) {
  const [selected, select] = useState(0);
  const stale = scene === 'stale';
  const StatusIcon = stale ? AlertTriangle : scene === 'paused' ? Pause : scene === 'control' ? Radio : Eye;

  return (
    <section className={styles.match} data-layout={layout}>
      <Summary snapshot={snapshot} stale={stale} />
      <div className={styles.board}>
        <div className={styles.command}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{bot.name}</h2>
            <span
              role="status"
              className={cn(
                'flex items-center gap-1.5 text-sm font-medium',
                stale || scene === 'paused' ? 'text-warning' : 'text-primary',
              )}
            >
              <StatusIcon className="size-4" />
              {state.status}
            </span>
          </div>
          <p className={cn('mt-2 mb-5 text-sm leading-6', stale ? 'text-warning' : 'text-muted-foreground')}>
            {state.hint}
          </p>
          <Actions state={state} act={act} scene={scene} />
        </div>
        <section className={styles.map} aria-label="战场示意图">
          <Battlefield units={snapshot.units} selected={selected} select={select} />
        </section>
        <Roster snapshot={snapshot} selected={selected} select={select} />
      </div>
    </section>
  );
}

export function BattleScreen(props: Props) {
  const { snapshot } = props.state;
  return snapshot ? <Match {...props} snapshot={snapshot} /> : <Setup {...props} />;
}

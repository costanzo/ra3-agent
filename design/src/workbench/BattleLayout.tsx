import { useState } from 'react';
import { ArrowLeft, Cable, CircleAlert, MonitorPlay, Activity } from 'lucide-react';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router';
import { Button } from '@/components/ui/button';
import { battleState } from '@/prototypes/battle/model';
import { SessionBar } from './Battle';
import { clock, useSession, type Session } from './session';
import { CommandCenter, Resources } from './command/CommandCenter';
import { FieldData } from './command/FieldData';

function AwaitMatch({ phase }: { phase: Session['phase'] }) {
  const advance = useSession(state => state.advance);
  const { status, hint } = battleState(phase);
  const offline = phase === 'offline';
  const Icon = offline ? Cable : MonitorPlay;
  return (
    <section className="mx-auto grid max-w-md justify-items-center gap-5 px-4 pt-[12vh] text-center">
      <Icon className="size-10 text-primary" strokeWidth={1.5} />
      <h1 className="page-title">{status}</h1>
      <p className="text-muted-foreground">{hint}</p>
      {phase !== 'waiting' && (
        <Button onClick={() => advance(offline ? 'menu' : 'waiting')}>{offline ? '模拟连接启动器' : '模拟入局'}</Button>
      )}
    </section>
  );
}

function RuntimeLog({ match }: { match: Session }) {
  const [filter, setFilter] = useState('全部');
  const logs = match.logs.filter(log => filter === '全部' || log.kind === filter);
  return (
    <section aria-label="运行日志" className="mx-auto max-w-5xl pt-6">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="日志类型" className="flex gap-1">
          {['全部', '状态', '采集', '指令'].map(kind => (
            <Button key={kind} variant="ghost" size="sm" aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
              {kind}
            </Button>
          ))}
        </div>
        <span className="subtle inline-flex items-center gap-2">
          <Activity className="size-4" />
          {clock(match.seconds)} · {battleState(match.phase).status}
        </span>
      </header>
      <ol className="rows border-t border-border">
        {logs.map(({ kind, text, time }, i) => (
          <li key={logs.length - i} className="flex items-baseline gap-4 py-3.5 sm:gap-7">
            <time className="subtle">{clock(time)}</time>
            <span className={'shrink-0 text-[13px] ' + (kind === '指令' ? 'text-primary' : 'text-muted-foreground')}>
              {kind}
            </span>
            <span>{text}</span>
          </li>
        ))}
      </ol>
      {!logs.length && <p className="subtle py-6 text-center">暂无{filter}记录</p>}
    </section>
  );
}

export default function BattleLayout() {
  const { current, advance } = useSession();
  if (!current) return <Navigate to="/play" replace />;
  const { phase, command } = current;
  const stale = phase === 'stale';
  const waiting = <AwaitMatch phase={phase} />;
  const resources = command && <Resources field={command.field} map={current.map} seconds={current.seconds} />;
  return (
    <div className="battle-layout">
      <header className="battle-nav">
        <Link to="/play" className="inline-flex w-fit items-center gap-2 hover:text-primary">
          <ArrowLeft className="size-4" />
          对战中心
        </Link>
        <nav className="tabs" aria-label="对战导航">
          <NavLink to="/battle" end>
            指挥中心
          </NavLink>
          <NavLink to="/battle/data">战场数据</NavLink>
          <NavLink to="/battle/logs">运行日志</NavLink>
        </nav>
        <div className="flex items-center justify-end gap-3">
          <span className="subtle">{current.mode === 'demo' ? '演示模式' : '模拟实机流程'}</span>
          {command && !stale && (
            <Button size="sm" className="h-8 px-2" variant="outline" onClick={() => advance('stale')}>
              模拟快照过期
            </Button>
          )}
        </div>
      </header>
      <main className="battle-main wrap-anywhere">
        {stale && (
          <p role="alert" className="flex shrink-0 items-center gap-2 pt-3 text-[13px] text-warning">
            <CircleAlert className="size-4" />
            快照已过期。{battleState(phase).hint}
          </p>
        )}
        <Routes>
          <Route
            index
            element={
              command ? (
                <>
                  {resources}
                  <CommandCenter command={command} phase={phase} />
                </>
              ) : (
                waiting
              )
            }
          />
          <Route
            path="data"
            element={
              command ? (
                <>
                  {resources}
                  <FieldData field={command.field} />
                </>
              ) : (
                waiting
              )
            }
          />
          <Route path="logs" element={<RuntimeLog match={current} />} />
          <Route path="*" element={<Navigate to="/battle" replace />} />
        </Routes>
      </main>
      <SessionBar inBattle />
    </div>
  );
}

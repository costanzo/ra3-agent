import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowRight, Pause, Play, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { battleState } from '@/prototypes/battle/model';
import { useSession } from './session';

export function useSessionLifecycle() {
  const phase = useSession(state => state.current?.phase);
  const running = phase === 'observe' || phase === 'control' || phase === 'paused';
  useEffect(() => {
    if (!running) return;
    // Pausing the bot does not pause the match.
    const timer = window.setInterval(useSession.getState().tick, 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (phase !== 'waiting') return;
    const timer = window.setTimeout(() => useSession.getState().advance('observe'), 950);
    return () => window.clearTimeout(timer);
  }, [phase]);
}

export function SessionBar({ inBattle = false }: { inBattle?: boolean }) {
  const { current, advance, finish } = useSession();
  const navigate = useNavigate();
  if (!current) return null;
  const { phase } = current;
  const state = battleState(phase);
  const actions = state.actions.filter(action => action.to !== 'setup');
  function end() {
    const id = finish();
    navigate(id ? '/history/' + id : '/play', { replace: true });
  }
  return (
    <aside className="session-bar" aria-label="当前对战">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <strong className="wrap-anywhere">{current.bot}</strong>
          <span
            role="status"
            className={
              'flex items-center gap-1.5 text-[13px] ' +
              (['offline', 'stale', 'paused'].includes(phase) ? 'text-warning' : 'text-primary')
            }
          >
            <Radio className="size-4" />
            {state.status}
          </span>
        </div>
        <p className="subtle mt-1 wrap-anywhere">
          {current.profile} · {current.version}
          {inBattle && (
            <span className="hidden lg:inline">
              {' '}
              · {current.strategy} · 储备 {current.reserve.toLocaleString('zh-CN')} · {current.modelName}
            </span>
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {inBattle ? (
          <>
            {state.snapshot &&
              actions.map(({ label, to }, i) => (
                <Button
                  key={to}
                  title={to === 'control' ? state.hint : undefined}
                  size="sm"
                  variant={i === 0 ? 'default' : 'outline'}
                  onClick={() => {
                    if (to !== 'setup') advance(to);
                  }}
                >
                  {to === 'paused' ? <Pause /> : to === 'control' ? <Play /> : null}
                  {label}
                </Button>
              ))}
            <Button variant="ghost" size="sm" onClick={end}>
              {state.snapshot ? '结束对局' : '取消启动'}
            </Button>
          </>
        ) : (
          <>
            {(phase === 'observe' || phase === 'control') && (
              <Button size="sm" variant="outline" onClick={() => advance('paused')}>
                <Pause />
                暂停
              </Button>
            )}
            <Link className="inline-flex items-center gap-1.5 p-2 text-primary" to="/battle">
              返回对战 <ArrowRight className="size-4" />
            </Link>
          </>
        )}
      </div>
    </aside>
  );
}

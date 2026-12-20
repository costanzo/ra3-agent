import { useLayoutEffect, useRef, type Ref } from 'react';
import { ArrowUp, Headset, Settings2 } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { useSettings } from '../settings/store';
import { clock, useSession, type CommandState, type Session } from '../session';
import styles from './command.module.css';

type Props = { command: CommandState; phase: Session['phase']; panel: Ref<HTMLElement> };

export function Advisor({ command, phase, panel }: Props) {
  const model = useSettings(state => state.models.find(m => m.id === state.advisorModelId));
  const { edit, ask, confirm, cancel } = useSession.getState();
  const { messages, draft, field, selected, pending } = command;
  const current = field.squads.find(s => s.id === selected)!;
  const stale = phase === 'stale';
  const history = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const feed = history.current;
    if (!feed) return;
    const showLatest = () => {
      feed.scrollTop = feed.scrollHeight;
    };
    showLatest();
    const observer = new ResizeObserver(showLatest);
    observer.observe(feed);
    return () => observer.disconnect();
  }, [messages, pending]);
  return (
    <section className={styles.advisor} aria-label="战局参谋" ref={panel}>
      <header className="flex items-center justify-between gap-3">
        <h2 className={styles.heading}>
          <Headset className="size-4.5 text-primary" />
          战局参谋
        </h2>
        <Link
          to="/settings/models"
          title="配置参谋模型"
          className="subtle inline-flex min-w-0 items-center gap-2 py-2 hover:text-primary"
        >
          <span className="truncate">{model ? model.name + ' · 模拟' : '本地模拟'}</span>
          <Settings2 className="size-4" />
        </Link>
      </header>
      <div className={styles.history} ref={history} role="log" aria-label="参谋对话" tabIndex={0}>
        {messages.map(({ from, text, time }, i) => (
          <div key={i} data-self={from === '我'}>
            <div className="subtle mb-1 flex gap-2">
              {from} <time>{clock(time)}</time>
            </div>
            <p>{text}</p>
          </div>
        ))}
      </div>
      {pending && (
        <div className={styles.pending} role="group" aria-label="待确认指令">
          <strong className="font-semibold">
            {current.name} × {current.count} · {pending.task}
          </strong>
          {phase !== 'control' && (
            <p className="subtle mt-1">
              {phase === 'paused' ? '请先恢复观察，再启用自动指挥。' : '启用自动指挥后，才能确认下达。'}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={phase !== 'control'} onClick={confirm}>
              确认下达
            </Button>
            <Button variant="ghost" size="sm" onClick={cancel}>
              取消
            </Button>
          </div>
        </div>
      )}
      <form
        onSubmit={event => {
          event.preventDefault();
          ask();
        }}
      >
        {!pending && (
          <div className={styles.suggestions}>
            {['局势如何', '敌方动向', '经济状况'].map(question => (
              <button type="button" disabled={stale} key={question} onClick={() => ask(question)}>
                {question}
              </button>
            ))}
          </div>
        )}
        <div className={styles.composer}>
          <textarea
            aria-label="向参谋提问或下令"
            placeholder={stale ? '快照过期，等待恢复' : '提问或下令，如「让 2 组回防」'}
            disabled={stale}
            rows={2}
            value={draft}
            onChange={event => edit(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                ask();
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="subtle inline-flex items-center gap-1.5">
              <span className={styles.index}>{selected}</span>
              {current.name}
            </span>
            <Button
              type="submit"
              aria-label="发送"
              title="发送 (Enter)"
              size="icon"
              className="size-8"
              disabled={stale || !draft.trim()}
            >
              <ArrowUp className="size-4.5" />
            </Button>
          </div>
        </div>
      </form>
    </section>
  );
}

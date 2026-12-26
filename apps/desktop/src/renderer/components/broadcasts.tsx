import {
  BrickWallFire,
  Eye,
  Factory,
  Flag,
  Hammer,
  Radar,
  Radio,
  ShieldX,
  Swords,
  UserMinus,
  UserPlus,
  Zap,
} from 'lucide-react';
import type { BattleEvent } from '@/lib/battle-report';

export function clock(value: number) {
  const seconds = Math.floor(value);
  return [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':');
}

const broadcastKinds = {
  观测: { icon: Radar, tone: 'neutral' },
  生产: { icon: Factory, tone: 'friendly' },
  消灭: { icon: Swords, tone: 'enemy' },
  摧毁: { icon: BrickWallFire, tone: 'enemy' },
  建造: { icon: Hammer, tone: 'friendly' },
  占领: { icon: Flag, tone: 'friendly' },
  损失: { icon: ShieldX, tone: 'loss' },
  新增: { icon: UserPlus, tone: 'friendly' },
  减少: { icon: UserMinus, tone: 'loss' },
  发现: { icon: Eye, tone: 'enemy' },
  电力: { icon: Zap, tone: 'neutral' },
} as const;
export function Broadcasts<T extends BattleEvent>({ items, seek }: { items: T[]; seek?: (item: T) => void }) {
  return (
    <section className="broadcasts" aria-label="战场播报">
      {!seek && (
        <h2>
          <Radio size={17} />
          战场播报
        </h2>
      )}
      <ol tabIndex={0} aria-label="最新事件" aria-live={seek ? 'off' : 'polite'} aria-relevant="additions">
        {items.map(item => {
          const { time, id, text, shortText, kind } = item;
          const { icon: Icon, tone } = broadcastKinds[kind];
          return (
            <li key={id} data-tone={tone}>
              {seek ? (
                <button
                  type="button"
                  aria-label={clock(time) + ' ' + kind + ' ' + (shortText ?? text)}
                  title="跳转到这条播报"
                  onClick={event => {
                    event.currentTarget.closest('ol')?.scrollTo(0, 0);
                    seek(item);
                  }}
                >
                  {clock(time)}
                </button>
              ) : (
                <time>{clock(time)}</time>
              )}
              <span>
                <Icon size={16} aria-hidden="true" />
                {kind}
              </span>
              {shortText ?? text}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

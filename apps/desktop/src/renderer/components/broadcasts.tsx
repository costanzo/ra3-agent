import { tr } from '../../i18n';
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

const labels = {
  observation: 'feed.observe',
  production: 'feed.production',
  eliminated: 'common.eliminated',
  destroyed: 'common.destroyed',
  build: 'feed.build',
  captured: 'common.captured',
  lost: 'common.lost',
  added: 'common.added',
  removed: 'common.removed',
  spotted: 'common.spotted',
  power: 'common.power',
} as const;
const broadcastKinds = {
  observation: { icon: Radar, tone: 'neutral' },
  production: { icon: Factory, tone: 'friendly' },
  eliminated: { icon: Swords, tone: 'enemy' },
  destroyed: { icon: BrickWallFire, tone: 'enemy' },
  build: { icon: Hammer, tone: 'friendly' },
  captured: { icon: Flag, tone: 'friendly' },
  lost: { icon: ShieldX, tone: 'loss' },
  added: { icon: UserPlus, tone: 'friendly' },
  removed: { icon: UserMinus, tone: 'loss' },
  spotted: { icon: Eye, tone: 'enemy' },
  power: { icon: Zap, tone: 'neutral' },
} as const;
export function Broadcasts<T extends BattleEvent>({ items, seek }: { items: T[]; seek?: (item: T) => void }) {
  return (
    <section className="broadcasts" aria-label={tr('common.battleFeed')}>
      {!seek && (
        <h2>
          <Radio size={17} />
          {tr('common.battleFeed')}
        </h2>
      )}
      <ol
        tabIndex={0}
        aria-label={tr('feed.latestEvents')}
        aria-live={seek ? 'off' : 'polite'}
        aria-relevant="additions"
      >
        {items.map(item => {
          const { time, id, text, shortText, kind } = item;
          const { icon: Icon, tone } = broadcastKinds[kind];
          return (
            <li key={id} data-tone={tone}>
              {seek ? (
                <button
                  type="button"
                  aria-label={clock(time) + ' ' + tr(labels[kind]) + ' ' + (shortText ?? text)}
                  title={tr('feed.jumpToThisEvent')}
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
                {tr(labels[kind])}
              </span>
              {shortText ?? text}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

import { Crosshair, Diamond, Square } from 'lucide-react';
import type { Snapshot } from './model';
import styles from './battle.module.css';

type Props = { units: Snapshot['units']; selected: number; select: (index: number) => void };

export function Battlefield({ units, selected, select }: Props) {
  const current = units[selected];
  return (
    <figure className={styles.figure}>
      <div className={styles.terrain}>
        <svg aria-hidden viewBox="0 0 760 540" className="absolute inset-0 size-full">
          <g stroke="#182f29" strokeWidth="2" fill="#c7e48b">
            <rect x="115" y="372" width="17" height="17" rx="2" />
            <rect x="142" y="401" width="11" height="11" rx="1" />
            <rect x="101" y="405" width="10" height="10" rx="1" />
            <rect x="154" y="370" width="10" height="10" rx="1" />
          </g>
          <g fill="#ff9a81" stroke="#532a2a" strokeWidth="1.5">
            <path d="M631 130l12 12-12 12-12-12z M602 111l8 8-8 8-8-8z M653 106l8 8-8 8-8-8z" />
            <path d="M457 243l8 8-8 8-8-8z M478 238l8 8-8 8-8-8z M491 260l8 8-8 8-8-8z" />
            <path d="M542 333l8 8-8 8-8-8z M565 350l8 8-8 8-8-8z" />
          </g>
          <g fill="#f5cb80" stroke="#533d20" strokeWidth="2">
            <circle cx="80" cy="346" r="6" />
            <circle cx="223" cy="438" r="6" />
            <circle cx="680" cy="194" r="6" />
            <circle cx="537" cy="102" r="6" />
          </g>
          <path
            d="M130 381Q157 317 253 328T356 275"
            fill="none"
            stroke="#c7e48b"
            strokeDasharray="6 6"
            strokeWidth="2"
          />
        </svg>
        {units.map((unit, i) => (
          <button
            key={unit.name}
            type="button"
            className={styles.marker}
            style={{ left: unit.position[0] + '%', top: unit.position[1] + '%' }}
            aria-label={unit.name + '，' + unit.count + ' 个，' + unit.task}
            aria-pressed={selected === i}
            onClick={() => select(i)}
          >
            <span>{i + 1}</span>
            {selected === i && (
              <span className={styles.callout}>
                {unit.name} × {unit.count}
              </span>
            )}
          </button>
        ))}
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 text-[13px] text-muted-foreground">
        <span className="flex items-center gap-2">
          <Crosshair className="size-4" />
          <span className={styles.title}>战场示意图</span>
          <span className={styles.selection}>
            {current.name} × {current.count}
          </span>
        </span>
        <span className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <Square className="size-2.5 fill-primary text-primary" />
            我方
          </span>
          <span className="flex items-center gap-1.5">
            <Diamond className="size-3 fill-[#ff9a81] text-[#ff9a81]" />
            敌方
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-[#f5cb80]" />
            矿点
          </span>
        </span>
      </figcaption>
    </figure>
  );
}

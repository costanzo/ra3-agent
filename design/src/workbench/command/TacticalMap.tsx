import { useRef } from 'react';
import { Diamond, Maximize2, Square, X } from 'lucide-react';
import terrain from '@/prototypes/battle/battle.module.css';
import type { Field } from './simulation';
import styles from './command.module.css';

type MapProps = { field: Field; selected: number; select: (id: number) => void };

const objectives: Record<string, [number, number]> = {
  前线集结: [17, 70],
  掩护步兵: [47, 51],
  侧翼侦察: [35, 20],
  采集矿石: [29, 81],
  进攻中路: [60, 46],
  回防基地: [16, 70],
  侦察侧翼: [34, 30],
};

function MapContent({ field, selected, select }: MapProps) {
  const active = field.squads.find(s => s.id === selected)!;
  const target = objectives[active.task];
  return (
    <>
      <div className={terrain.terrain}>
        <svg aria-hidden viewBox="0 0 760 540" className="absolute inset-0 size-full">
          <g fill="#f5cb80" stroke="#533d20" strokeWidth="2">
            <circle cx="80" cy="346" r="7" />
            <circle cx="223" cy="438" r="7" />
            <circle cx="680" cy="194" r="7" />
            <circle cx="537" cy="102" r="7" />
          </g>
          {target && (
            <line
              x1={active.position[0] + '%'}
              y1={active.position[1] + '%'}
              x2={target[0] + '%'}
              y2={target[1] + '%'}
              stroke="#e4fab3"
              strokeDasharray="6 6"
              strokeWidth="2.5"
            />
          )}
          <g stroke="#182f29" strokeWidth="2" fill="#c7e48b">
            {field.friendly
              .filter(e => e.kind === 'building')
              .map(e => (
                <rect key={e.id} x={e.position[0] * 7.6 - 8} y={e.position[1] * 5.4 - 8} width="16" height="16" rx="2">
                  <title>{e.name}</title>
                </rect>
              ))}
          </g>
          <g fill="#ff9a81" stroke="#532a2a" strokeWidth="2">
            {field.enemy.map(e => (
              <path
                key={e.id}
                transform={'translate(' + e.position[0] * 7.6 + ' ' + e.position[1] * 5.4 + ')'}
                d={e.kind === 'building' ? 'M0 -13L13 0L0 13L-13 0Z' : 'M0 -9L9 0L0 9L-9 0Z'}
              >
                <title>{e.name}</title>
              </path>
            ))}
          </g>
        </svg>
        {field.squads.map(({ id, name, count, task, position }) => (
          <button
            key={id}
            type="button"
            className={terrain.marker}
            style={{ left: position[0] + '%', top: position[1] + '%' }}
            aria-label={'定位' + name + '，' + count + ' 个单位，' + task}
            aria-pressed={selected === id}
            onClick={() => select(id)}
          >
            <span>{id}</span>
            {selected === id && (
              <span className={terrain.callout}>
                {name} × {count}
              </span>
            )}
          </button>
        ))}
      </div>
      <figcaption>
        <span>
          <Square className="size-2.5 fill-[#c7e48b] text-[#c7e48b]" />
          我方
        </span>
        <span>
          <Diamond className="size-3 fill-[#ff9a81] text-[#ff9a81]" />
          可见敌方
        </span>
        <span>
          <span className="size-2.5 rounded-full bg-[#f5cb80]" />
          矿点
        </span>
      </figcaption>
    </>
  );
}

export function TacticalMap(props: MapProps) {
  const fullscreen = useRef<HTMLDialogElement>(null);
  return (
    <>
      <figure className={styles.map} aria-label="战术地图">
        <MapContent {...props} />
        <button
          type="button"
          className={styles.zoom}
          aria-label="放大地图"
          title="放大地图"
          onClick={() => fullscreen.current?.showModal()}
        >
          <Maximize2 className="size-4" />
        </button>
      </figure>
      <dialog className={styles.expanded} aria-label="大地图" ref={fullscreen}>
        <figure className={styles.map}>
          <MapContent {...props} />
          <button
            type="button"
            className={styles.zoom}
            aria-label="关闭大地图"
            onClick={() => fullscreen.current?.close()}
          >
            <X className="size-5" />
          </button>
        </figure>
      </dialog>
    </>
  );
}

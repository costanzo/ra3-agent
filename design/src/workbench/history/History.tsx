import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import { Link, Route, Routes, useParams, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Battlefield } from '@/prototypes/battle/Battlefield';
import { battleState, type Snapshot } from '@/prototypes/battle/model';
import { useHistory, type MatchRecord } from './store';
import { clock } from '../session';

const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function Result({ result }: Pick<MatchRecord, 'result'>) {
  const color = { 胜利: 'text-primary', 战败: 'text-warning', 已结束: 'text-muted-foreground' };
  return <span className={color[result]}>{result}</span>;
}

function Records() {
  const records = useHistory(state => state.records);
  const [query, setQuery] = useSearchParams();
  const result = query.get('result') || '';
  const filter = query.get('filter') || '';
  const shown = records.filter(
    record =>
      (!result || record.result === result) &&
      [record.bot, record.profile, record.map].some(value => value.includes(filter.trim())),
  );

  return (
    <>
      <div className="page-heading">
        <h1 className="page-title">对战记录</h1>
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="field min-w-0 flex-1"
            type="search"
            aria-label="搜索记录"
            placeholder="机器人、方案或地图"
            value={filter}
            onChange={event => setQuery({ filter: event.target.value, result }, { replace: true })}
          />
          <select
            className="field"
            aria-label="对战结果"
            style={{ width: 'auto' }}
            value={result}
            onChange={event => setQuery({ filter, result: event.target.value }, { replace: true })}
          >
            <option value="">全部结果</option>
            <option>胜利</option>
            <option>战败</option>
            <option>已结束</option>
          </select>
        </div>
      </div>
      <ul className="rows">
        {shown.map(record => (
          <li key={record.id}>
            <Link
              to={record.id}
              className="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 gap-y-1 py-5 hover:bg-muted md:grid-cols-[1.3fr_1fr_1fr_auto_4rem_auto]"
            >
              <strong className="min-w-0 text-base font-semibold wrap-anywhere">{record.bot}</strong>
              <span className="col-start-1 row-start-2 text-muted-foreground wrap-anywhere md:col-auto md:row-auto">
                {record.profile}
              </span>
              <span className="text-muted-foreground">{record.map}</span>
              <span className="col-start-2 row-start-2 md:col-auto md:row-auto">{clock(record.seconds)}</span>
              <span className="col-start-3 row-start-1 text-right md:col-auto md:row-auto">
                <Result result={record.result} />
              </span>
              <ChevronRight aria-hidden className="hidden size-4 text-muted-foreground md:block" />
              <span className="subtle col-span-full">
                {date.format(record.startedAt)} · {record.mode === 'demo' ? '演示模式' : '实机模式（模拟）'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {!shown.length && (
        <div className="my-14 text-center">
          <p className="mb-4">{records.length ? '没有匹配的记录' : '还没有对战记录'}</p>
          {records.length > 0 ? (
            <Button variant="outline" onClick={() => setQuery({})}>
              清除筛选
            </Button>
          ) : (
            <Link to="/play" className="text-primary">
              前往对战中心
            </Link>
          )}
        </div>
      )}
    </>
  );
}

function Events({ record, position, seek }: { record: MatchRecord; position?: number; seek?: (time: number) => void }) {
  const active = record.events.findLastIndex(event => event.time <= (position ?? -1));
  const style =
    'flex w-full items-baseline gap-4 rounded-md py-3 px-2 text-left hover:bg-muted aria-[current=step]:bg-muted aria-[current=step]:text-primary';
  return (
    <section className="min-w-0">
      <h2 className="mb-3 text-base font-semibold">对局事件</h2>
      {record.events.length === 0 && <p className="subtle">这场对局未记录事件。</p>}
      <ol className="divide-y divide-border">
        {record.events.map((event, i) => {
          const label = (
            <>
              <span className="subtle">{clock(event.time)}</span>
              <span className="wrap-anywhere">{event.text}</span>
            </>
          );
          return (
            <li key={i}>
              {seek ? (
                <button
                  type="button"
                  className={style}
                  aria-current={active === i ? 'step' : undefined}
                  onClick={() => seek(event.time)}
                >
                  {label}
                </button>
              ) : (
                <Link className={style} to={'replay?t=' + event.time}>
                  {label}
                  <Play aria-hidden className="ml-auto size-3.5 self-center text-muted-foreground" />
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Details({ record }: { record: MatchRecord }) {
  const fields = [
    ['开局时间', date.format(record.startedAt)],
    ['对局时长', clock(record.seconds)],
    ['运行模式', record.mode === 'demo' ? '演示模式' : '实机模式（模拟）'],
    ['机器人', record.bot],
    ['脚本版本', record.version],
    ['配置方案', record.profile],
    ['决策方式', record.modelName ?? '本地策略'],
    ['经济储备', record.reserve.toLocaleString('zh-CN')],
    ['进攻倾向', record.strategy],
  ];
  return (
    <>
      <div className="page-heading">
        <h1 className="page-title">
          {record.map} · <Result result={record.result} />
        </h1>
        <Link
          to="replay"
          className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 font-medium text-primary-foreground hover:bg-primary/90"
        >
          <Play className="size-4" />
          模拟回放
        </Link>
      </div>
      <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-16">
        <dl className="rows">
          {fields.map(([key, value]) => (
            <div key={key} className="row">
              <dt className="subtle">{key}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
        <Events record={record} />
      </div>
    </>
  );
}

// Prototype records contain events only. Unit tracks illustrate the playback controls.
function demoFrame(progress: number): Snapshot['units'] {
  const units = battleState('observe').snapshot!.units;
  const start = [
    [29, 62],
    [18, 57],
    [34, 42],
    [24, 78],
  ];
  return units.map((unit, index) => {
    const [x, y] = start[index] ?? unit.position;
    return {
      ...unit,
      count: Math.ceil(unit.count * (0.25 + 0.75 * progress)),
      position: [x + (unit.position[0] - x) * progress, y + (unit.position[1] - y) * progress],
    };
  });
}

function Replay({ record }: { record: MatchRecord }) {
  const [params] = useSearchParams();
  const duration = record.seconds;
  const [position, setPosition] = useState(() => Math.max(0, Math.min(Number(params.get('t')) || 0, duration)));
  const [selected, select] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const ended = position >= duration;
  useEffect(() => {
    if (!playing) return;
    if (ended) {
      setPlaying(false);
      return;
    }
    const timer = window.setInterval(() => setPosition(time => Math.min(time + 1, duration)), 1000 / speed);
    return () => window.clearInterval(timer);
  }, [duration, ended, playing, speed]);

  return (
    <>
      <div className="page-heading">
        <h1 className="page-title">{record.map} · 模拟回放</h1>
        <span className="subtle wrap-anywhere">
          {record.bot} · {record.profile}
        </span>
      </div>
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <section className="min-w-0">
          <Battlefield units={demoFrame(duration ? position / duration : 0)} selected={selected} select={select} />
          <input
            aria-label="回放进度"
            type="range"
            className="mt-4 h-6 w-full cursor-pointer accent-primary"
            min={0}
            max={duration}
            value={position}
            onChange={event => setPosition(event.target.valueAsNumber)}
            disabled={!duration}
          />
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <Button
              size="icon"
              aria-label={playing ? '暂停回放' : ended ? '重新播放' : '播放'}
              disabled={!duration}
              onClick={() => {
                if (ended) setPosition(0);
                setPlaying(!playing);
              }}
            >
              {playing ? <Pause /> : ended ? <RotateCcw /> : <Play />}
            </Button>
            <span>
              {clock(position)} <span className="text-muted-foreground">/ {clock(duration)}</span>
            </span>
            <select
              aria-label="播放倍速"
              className="field ml-auto"
              style={{ width: 'auto' }}
              value={speed}
              onChange={event => setSpeed(Number(event.target.value))}
            >
              {[1, 2, 4, 8, 16].map(rate => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
          </div>
          <p className="subtle mt-4">地图上的部队数量和位置由原型模拟。</p>
        </section>
        <Events record={record} position={position} seek={setPosition} />
      </div>
    </>
  );
}

function RecordPage({ replay = false }: { replay?: boolean }) {
  const { matchId } = useParams();
  const record = useHistory(state => state.records.find(item => item.id === matchId));
  return (
    <>
      <Link
        to={replay && record ? '/history/' + record.id : '/history'}
        className="mb-4 inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {replay && record ? '对局详情' : '对战记录'}
      </Link>
      {!record ? (
        <h1 className="page-title">找不到这场对局</h1>
      ) : replay ? (
        <Replay key={record.id} record={record} />
      ) : (
        <Details record={record} />
      )}
    </>
  );
}

export default function History() {
  return (
    <div className="page">
      <Routes>
        <Route index element={<Records />} />
        <Route path=":matchId" element={<RecordPage />} />
        <Route path=":matchId/replay" element={<RecordPage replay />} />
        <Route path="*" element={<RecordPage />} />
      </Routes>
    </div>
  );
}

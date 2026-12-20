import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Bot, ChevronDown, ChevronRight, Gamepad2, Layers2, MonitorPlay, Pencil, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { type Bot as Robot, type Profile, useBots } from './bots/store';
import { useSettings } from './settings/store';
import { useHistory, type MatchRecord } from './history/store';
import { clock, useSession } from './session';
import styles from './play.module.css';

function Plan({ bot, profile, modelName }: { bot: Robot; profile: Profile; modelName: string }) {
  const target = profile.strategy === '保守' ? [235, 338] : profile.strategy === '激进' ? [571, 196] : [370, 267];
  const [x, y] = target;
  return (
    <figure className={styles.plan}>
      <div className={styles.map}>
        <svg viewBox="0 0 760 540" role="img" aria-label={profile.strategy + '策略路线示意图'}>
          <g fill="#ff9a81" stroke="#542d23" strokeWidth="3">
            <path d="M635 114l18 18-18 18-18-18zM596 132l10 10-10 10-10-10zM649 166l10 10-10 10-10-10z" />
          </g>
          <path
            d={`M129 385 Q153 315 235 338 Q${(x + 235) / 2} ${y} ${x} ${y}`}
            fill="none"
            stroke="#e3f8ac"
            strokeWidth="3"
            strokeDasharray="9 7"
          />
          <g fill="#d6ec99" stroke="#233c22" strokeWidth="3">
            <rect x="115" y="370" width="28" height="28" rx="3" />
            <rect x="86" y="378" width="16" height="16" rx="2" />
            <rect x="122" y="411" width="16" height="16" rx="2" />
          </g>
          <g className={styles.target} style={{ transform: `translate(${x}px, ${y}px)` }}>
            <circle r="44" fill="#d6ec99" fillOpacity=".12" stroke="#d6ec99" strokeWidth="2" />
            <circle r="8" fill="#ebffb9" stroke="#243918" strokeWidth="2" />
            <path d="M0-55v22M0 55v-22M-55 0h22M55 0h-22" stroke="#e3f8ac" strokeWidth="3" />
          </g>
        </svg>
        <span>战术示意图</span>
      </div>
      <figcaption>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <strong className="text-lg font-semibold">{bot.name}</strong>
          <span className="subtle">{profile.version}</span>
        </div>
        <p className="subtle mt-1.5">{bot.description}</p>
        <dl className="mt-5 flex flex-wrap gap-x-9 gap-y-3">
          <div>
            <dt>进攻倾向</dt>
            <dd>{profile.strategy}</dd>
          </div>
          <div>
            <dt>经济储备</dt>
            <dd>{profile.reserve.toLocaleString('zh-CN')}</dd>
          </div>
          <div>
            <dt>决策方式</dt>
            <dd>{modelName}</dd>
          </div>
        </dl>
      </figcaption>
    </figure>
  );
}

const date = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function Recent() {
  const records = useHistory(state => state.records);
  if (!records.length) return null;
  return (
    <section className={styles.recent}>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-lg font-semibold">最近对战</h2>
        <Link to="/history" className="subtle flex items-center gap-1 hover:text-primary">
          全部记录 <ChevronRight className="size-4" />
        </Link>
      </div>
      <ul className="rows">
        {records.slice(0, 3).map(record => (
          <li key={record.id}>
            <Link className={styles.record} to={'/history/' + record.id}>
              <span
                className={
                  record.result === '胜利'
                    ? 'text-primary'
                    : record.result === '战败'
                      ? 'text-warning'
                      : 'text-muted-foreground'
                }
              >
                {record.result}
              </span>
              <strong className="truncate font-medium">{record.bot}</strong>
              <span className="truncate">{record.profile}</span>
              <span>{record.map}</span>
              <span>{clock(record.seconds)}</span>
              <span>{date.format(record.startedAt)}</span>
              <ChevronRight className="size-4" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PlayCenter() {
  const { bots, selectedId, profileId, select } = useBots();
  const bot = bots.find(entry => entry.id === selectedId) ?? bots[0];
  const profile = bot.profiles.find(entry => entry.id === profileId) ?? bot.profiles[0];
  const modelName = useSettings(s => s.models.find(model => model.id === profile.modelId)?.name) ?? '本地策略';
  const [mode, setMode] = useState<MatchRecord['mode']>(() =>
    localStorage.getItem('ra3-design-mode') === 'native' ? 'native' : 'demo',
  );
  const { current, start } = useSession();
  const navigate = useNavigate();
  return (
    <section className="page">
      <header className="page-heading">
        <h1 className="page-title">对战中心</h1>
        <span className="subtle">本地原型 · 不连接游戏</span>
      </header>
      <div className={styles.launch}>
        <form
          className={styles.form}
          onSubmit={event => {
            event.preventDefault();
            if (!current) start(bot.name, profile, mode, modelName);
            navigate('/battle');
          }}
        >
          <div>
            <div className={styles.label}>
              <label htmlFor="play-bot">机器人</label>
              <Link to="/bots">管理机器人</Link>
            </div>
            <div className={styles.choice}>
              <Bot />
              <select id="play-bot" value={bot.id} onChange={event => select(event.target.value)}>
                {bots.map(entry => (
                  <option value={entry.id} key={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
              <ChevronDown />
            </div>
          </div>
          <div>
            <div className={styles.label}>
              <label htmlFor="play-profile">配置方案</label>
              <Link to={`/bots/${bot.id}/profiles/${profile.id}?from=play`}>
                <Pencil className="size-3.5" />
                编辑方案
              </Link>
            </div>
            <div className={styles.choice}>
              <Layers2 />
              <select id="play-profile" value={profile.id} onChange={event => select(bot.id, event.target.value)}>
                {bot.profiles.map(item => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <ChevronDown />
            </div>
          </div>
          <fieldset>
            <legend className={styles.label}>运行模式</legend>
            <div className={styles.modes}>
              {(['demo', 'native'] as const).map(value => (
                <label key={value}>
                  <input
                    type="radio"
                    className="sr-only"
                    name="mode"
                    value={value}
                    checked={mode === value}
                    onChange={() => {
                      localStorage.setItem('ra3-design-mode', value);
                      setMode(value);
                    }}
                  />
                  {value === 'demo' ? (
                    <>
                      <MonitorPlay />
                      演示模式
                    </>
                  ) : (
                    <>
                      <Gamepad2 />
                      实机对战
                    </>
                  )}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <Button className="h-12 w-full text-[15px] font-semibold" data-action="launch" type="submit">
              <Play aria-hidden className="size-4" />
              {current ? '继续当前对战' : '启动对战'}
            </Button>
            <p className="subtle mt-3 text-center" role="status">
              {current
                ? '新的选择将在下次启动时生效。'
                : mode === 'native'
                  ? '仅模拟实机连接流程，不启动游戏。'
                  : '入局后先观察，由你启用自动指挥。'}
            </p>
          </div>
        </form>
        <Plan bot={bot} profile={profile} modelName={modelName} />
      </div>
      <Recent />
    </section>
  );
}

import { useState } from 'react';
import { ArrowLeft, ChevronRight, Play, Plus } from 'lucide-react';
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { Button } from '@/components/ui/button';
import { bots as templates } from '@/prototypes/battle/model';
import { useSettings } from '@/workbench/settings/store';
import { useBots, type Bot, type Profile } from './store';

function Choose({ bot, profile }: { bot: Bot; profile: Profile }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      onClick={() => {
        useBots.getState().select(bot.id, profile.id);
        navigate('/play');
      }}
    >
      <Play />
      用于对战
    </Button>
  );
}

function Library() {
  const { bots, selectedId, profileId } = useBots();
  const navigate = useNavigate();
  return (
    <>
      <header className="page-heading">
        <h1 className="page-title">机器人</h1>
        <Button onClick={() => navigate('/bots/new')}>
          <Plus />
          新建机器人
        </Button>
      </header>
      <div className="rows">
        {bots.map(bot => {
          const profile = bot.profiles.find(p => bot.id === selectedId && p.id === profileId) ?? bot.profiles[0];
          return (
            <div key={bot.id} className="row">
              <Link className="group min-w-0 flex-auto basis-56" to={bot.id}>
                <h2 className="flex items-center gap-2 text-base font-semibold group-hover:text-primary">
                  <span className="break-all">{bot.name}</span>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </h2>
                <p className="subtle mt-1">{bot.description}</p>
              </Link>
              <div className="flex flex-wrap items-center gap-4">
                <Link className="text-muted-foreground hover:text-foreground" to={bot.id + '/profiles'}>
                  {bot.profiles.length} 个方案
                </Link>
                <Choose bot={bot} profile={profile} />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function NewBot() {
  const navigate = useNavigate();
  const { bots, createBot } = useBots();
  const [template, setTemplate] = useState<string>(templates[0].id);
  const [name, setName] = useState('');
  const taken = bots.some(bot => bot.name === name.trim());
  return (
    <>
      <h1 className="page-title">新建机器人</h1>
      <form
        className="mt-7 grid max-w-lg gap-5"
        onSubmit={event => {
          event.preventDefault();
          if (!taken && name.trim()) navigate('/bots/' + createBot(name, template), { replace: true });
        }}
      >
        <label className="grid gap-2">
          机器人名称
          <input className="field" required maxLength={40} value={name} onChange={e => setName(e.target.value)} />
        </label>
        {taken && (
          <p role="alert" className="text-warning">
            该名称已被使用，请换一个名称。
          </p>
        )}
        <label className="grid gap-2">
          脚本模板
          <select className="field" value={template} onChange={e => setTemplate(e.target.value)}>
            {templates.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex gap-2">
          <Button type="submit" disabled={!name.trim() || taken}>
            创建机器人
          </Button>
          <Button variant="ghost" onClick={() => navigate('/bots')}>
            取消
          </Button>
        </div>
      </form>
    </>
  );
}

function ProfileEditor({ bot }: { bot: Bot }) {
  const { id } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const models = useSettings(state => state.models);
  const existing = bot.profiles.find(p => p.id === id);
  const [draft, setDraft] = useState<Profile>(() => {
    const base = existing ?? { ...bot.profiles[0], id: crypto.randomUUID(), name: '' };
    const version = bot.versions.find(v => v.tag === query.get('version'));
    return version ? { ...base, version: version.tag } : base;
  });
  const fromPlay = query.get('from') === 'play';
  const back = fromPlay ? '/play' : '/bots/' + bot.id + '/profiles';
  const taken = bot.profiles.some(p => p.id !== draft.id && p.name === draft.name.trim());
  if (!existing && id !== 'new') return <Navigate to={back} replace />;
  return (
    <form
      className="my-6 grid max-w-xl gap-5 sm:grid-cols-2"
      onSubmit={event => {
        event.preventDefault();
        if (!draft.name.trim() || taken) return;
        const state = useBots.getState();
        state.saveProfile(bot.id, { ...draft, name: draft.name.trim() });
        if (fromPlay) state.select(bot.id, draft.id);
        navigate(back, { replace: true });
      }}
    >
      <label className="grid gap-2 sm:col-span-2">
        方案名称
        <input
          className="field"
          value={draft.name}
          maxLength={40}
          required
          onChange={e => setDraft({ ...draft, name: e.target.value })}
        />
        {taken && (
          <span role="alert" className="text-warning">
            该机器人已有同名方案。
          </span>
        )}
      </label>
      <label className="grid gap-2">
        脚本版本
        <select className="field" value={draft.version} onChange={e => setDraft({ ...draft, version: e.target.value })}>
          {bot.versions.map(v => (
            <option key={v.tag}>{v.tag}</option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-2">
        AI 模型
        <select className="field" value={draft.modelId} onChange={e => setDraft({ ...draft, modelId: e.target.value })}>
          <option value="">仅本地策略</option>
          {models.map(model => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-2">
        进攻倾向
        <select
          className="field"
          value={draft.strategy}
          onChange={e => setDraft({ ...draft, strategy: e.target.value })}
        >
          {['均衡', '激进', '保守'].map(strategy => (
            <option key={strategy}>{strategy}</option>
          ))}
        </select>
      </label>
      <label className="grid gap-2">
        经济储备
        <input
          className="field"
          type="number"
          required
          min={0}
          max={999999}
          value={Number.isNaN(draft.reserve) ? '' : draft.reserve}
          onChange={e => setDraft({ ...draft, reserve: e.target.valueAsNumber })}
        />
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={!draft.name.trim() || taken}>
          {existing ? '保存方案' : '创建方案'}
        </Button>
        <Button variant="ghost" onClick={() => navigate(back)}>
          取消
        </Button>
      </div>
    </form>
  );
}

function Profiles({ bot }: { bot: Bot }) {
  const navigate = useNavigate();
  return (
    <div className="rows">
      {bot.profiles.map(p => (
        <div key={p.id} className="row">
          <div className="min-w-0">
            <h2 className="break-all text-base font-semibold">{p.name}</h2>
            <p className="subtle mt-1">
              {p.version} · {p.strategy} · 储备 {p.reserve.toLocaleString('zh-CN')}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button size="sm" variant="outline" onClick={() => navigate(p.id)}>
              编辑
            </Button>
            <Choose bot={bot} profile={p} />
          </div>
        </div>
      ))}
      <Button className="mt-5" onClick={() => navigate('new')}>
        <Plus />
        新建方案
      </Button>
    </div>
  );
}

function Debug({ bot, profile }: { bot: Bot; profile: Profile }) {
  const [selected, setSelected] = useState(profile.id);
  const [started, start] = useState(false);
  const current = bot.profiles.find(p => p.id === selected) ?? profile;
  return (
    <div className="mt-6 max-w-xl">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 grow gap-2">
          配置方案
          <select
            className="field"
            value={current.id}
            onChange={e => {
              setSelected(e.target.value);
              start(false);
            }}
          >
            {bot.profiles.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <Button onClick={() => start(!started)}>{started ? '清空日志' : '模拟运行'}</Button>
      </div>
      <div role="log" className="mt-6 space-y-2">
        {started && (
          <>
            <p>00:00　载入脚本 {current.version}</p>
            <p>
              00:01　{current.strategy}策略，保留资金 {current.reserve}
            </p>
            <p>00:02　{current.reserve > 800 ? '资金低于储备，暂缓训练。' : '资金充足，训练维和步兵。'}</p>
          </>
        )}
      </div>
    </div>
  );
}

function Detail() {
  const { botId } = useParams();
  const location = useLocation();
  const { bots, selectedId, profileId } = useBots();
  const bot = bots.find(item => item.id === botId);
  if (!bot) return <Navigate replace to="/bots" />;
  const profile = bot.profiles.find(p => bot.id === selectedId && p.id === profileId) ?? bot.profiles[0];
  const path = '/bots/' + bot.id;
  return (
    <section key={bot.id}>
      <Link to="/bots" className="mb-4 inline-flex items-center gap-2 text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        机器人
      </Link>
      <header className="page-heading">
        <h1 className="page-title break-all">{bot.name}</h1>
      </header>
      <nav className="tabs" aria-label="机器人管理">
        <NavLink end to={path}>
          概览
        </NavLink>
        <NavLink to={path + '/profiles'}>配置方案</NavLink>
        <NavLink to={path + '/versions'}>版本管理</NavLink>
        <NavLink to={path + '/debug'}>开发调试</NavLink>
      </nav>
      <Routes>
        <Route
          index
          element={
            <div className="my-6 grid justify-items-start gap-5">
              <p>{bot.description}</p>
              <p className="break-all">
                {profile.name} · {profile.version} · {profile.strategy} · 储备 {profile.reserve.toLocaleString('zh-CN')}
              </p>
              <Choose bot={bot} profile={profile} />
            </div>
          }
        />
        <Route path="profiles" element={<Profiles bot={bot} />} />
        <Route path="profiles/:id" element={<ProfileEditor key={location.key} bot={bot} />} />
        <Route
          path="versions"
          element={
            <div className="rows">
              {bot.versions.map(v => (
                <div className="row" key={v.tag}>
                  <div>
                    <strong>{v.tag}</strong>
                    <p className="subtle mt-1">{v.notes}</p>
                  </div>
                  {v.tag === profile.version ? (
                    <span className="subtle break-all">{profile.name} 正在使用</span>
                  ) : (
                    <Link
                      className="text-primary hover:underline"
                      to={path + '/profiles/' + profile.id + '?version=' + v.tag}
                    >
                      用此版本编辑方案
                    </Link>
                  )}
                </div>
              ))}
            </div>
          }
        />
        <Route path="debug" element={<Debug bot={bot} profile={profile} />} />
        <Route path="*" element={<Navigate replace to={path} />} />
      </Routes>
    </section>
  );
}

export default function Bots() {
  return (
    <div className="page">
      <Routes>
        <Route index element={<Library />} />
        <Route path="new" element={<NewBot />} />
        <Route path=":botId/*" element={<Detail />} />
      </Routes>
    </div>
  );
}

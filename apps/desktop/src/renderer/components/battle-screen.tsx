import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  Banknote,
  Building2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Clock3,
  Headset,
  Map as MapIcon,
  Minus,
  PanelsTopLeft,
  Square,
  TrendingUp,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { Feed, Snapshot, Status } from '../../feed';
import type { UnitRosterView } from '../../unit-roster';
import type { MapObjects } from '@/lib/map-objects';
import { battleGroups, type BattleGroup, type BattleReport } from '@/lib/battle-report';
import { executeOrder, planOrder, tasks, type FieldOrder, type OrderContext } from '@/lib/field-order';
import { fieldReply } from '@/lib/field-chat';
import { canTakeControl, type Battle } from '@/lib/use-battle';
import { AdvisorPanel, AdvisorSwitch, ModelReply, replyPreview, useBattleAdvisor } from './advisor';
import { FieldData } from './field-data';
import { ControlGroups, useControlGroups } from './control-groups';
import { RuntimeLog } from './runtime-log';
import { MatchMapPanel, useMatchMap } from './match-map-panel';
import { MapName } from './map-name';
import { BattleBar } from './battle';
import { RecentCommands } from './command-history';
import type { GameDockControls } from '@/lib/use-game-dock';
import { useAdvisorDrawer } from '@/lib/use-advisor-drawer';
import { Broadcasts, clock } from './broadcasts';

type Props = {
  matchId: string;
  feed: Feed;
  status: Status;
  snapshot: Snapshot | null;
  roster?: UnitRosterView;
  objects: MapObjects;
  report: BattleReport;
  battle: Battle;
  visible: boolean;
  waiting: string;
  mapName: string;
  onMapName: (name: string) => void;
  back: () => void;
  gameSettings: () => void;
  dock: GameDockControls;
};
const number = (value?: number | null) => value?.toLocaleString('zh-CN') ?? '—';
function Resources({
  mapName,
  status,
  report,
  snapshot,
  dock,
  metrics,
  inert,
}: Props & { metrics?: boolean; inert?: boolean }) {
  const credit = number(snapshot?.player.credits ?? status.localPlayerCredits);
  const power = snapshot?.player.power;
  const consumed = number(power?.consumed);
  const generated = number(power?.generated);
  const units = number(snapshot?.unitCount);
  const buildings = number(snapshot?.buildingCount);
  const delta = report.netCredits;
  const change = (delta != null && delta > 0 ? '+' : '') + number(delta);
  return (
    <div className="field-resources" inert={inert}>
      {!metrics && (
        <div>
          <h1>
            <MapIcon size={17} />
            <MapName value={mapName} bilingual />
          </h1>
          <time title="本局观测时长">
            <Clock3 size={15} />
            {clock(report.elapsed)}
          </time>
        </div>
      )}
      {(metrics || !dock.size) && (
        <dl>
          <div>
            <dt>
              <Banknote />
              资金
            </dt>
            <dd id="credits" title={credit}>
              {credit}
            </dd>
          </div>
          <div title="最近 60 秒内的资金净变化，包含收入和支出">
            <dt>
              <TrendingUp />
              <span className="credit-window">
                {report.windowSeconds ? '近 ' + report.windowSeconds + ' 秒' : ''}净变化
              </span>
            </dt>
            <dd data-negative={delta != null && delta < 0} className="credit-change" title={change}>
              {change}
            </dd>
          </div>
          <div title="耗电 / 供电">
            <dt>
              <Zap />
              电力
            </dt>
            <dd
              id="power"
              title={`耗电 ${consumed} / 供电 ${generated}`}
              data-negative={power && power.consumed > power.generated}
            >
              {consumed}
              <span> / {generated}</span>
            </dd>
          </div>
          <div>
            <dt>
              <Users />
              单位
            </dt>
            <dd id="unit-count" title={units}>
              {units}
            </dd>
          </div>
          <div>
            <dt>
              <Building2 />
              建筑
            </dt>
            <dd title={buildings}>{buildings}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

type ChatLine = { time: number; from: '我' | '编组' | '手动指令'; text: string; questionId?: string };
type Proposal = { order: FieldOrder; name: string };
const tabs = { command: '指挥中心', data: '战场数据', logs: '运行日志' };
type Tab = keyof typeof tabs;

function latestReply(line: ChatLine | undefined, { view, error }: ReturnType<typeof useBattleAdvisor>) {
  if (error) return error;
  if (line?.questionId) return replyPreview(view?.replies.find(r => r.id === line.questionId));
  if (line && line.from !== '我') return line.text;
  return view?.alerts[0]?.suggestion;
}

export function BattleScreen(props: Props) {
  const { matchId, feed, battle, roster, report, snapshot, status, objects, waiting, visible } = props;
  const { agent } = battle;
  const [tab, setTab] = useState<Tab>('command');
  const [large, expand] = useState(false);
  const [selected, select] = useState<string>();
  const [draft, edit] = useState('');
  const [lines, update] = useState<ChatLine[]>([]);
  const [pending, propose] = useState<Proposal>();
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState('');
  const messages = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const analysis = useBattleAdvisor(matchId);
  const { profile, view } = analysis;
  const blocked = profile && analysis.blocked;
  const latest = view?.replies.at(-1);
  const mapButton = useRef<HTMLButtonElement>(null);
  const autoGroups = useMemo(() => battleGroups(snapshot, roster, agent), [snapshot, roster, agent]);
  const docked = !!props.dock.size;
  const viewMap = visible && tab === 'command';
  const map = useMatchMap(matchId, feed.connection === 'connected' && !!feed.mapReady);
  const drawer = useAdvisorDrawer(!!profile && docked && viewMap && !large);
  const collapsed = docked && !drawer.isOpen;
  const stale = snapshot?.freshness === 'stale' || status.snapshotState === 'stale';
  const fresh = !!snapshot && !stale && status.snapshotState === 'fresh';
  const manual = useControlGroups(
    snapshot,
    status.source === 'native',
    viewMap && fresh && !drawer.isOpen && !sending && !pending,
    () => {
      propose(undefined);
      setReceipt('');
    },
    (order, name) => {
      if (!battle.active || agent?.mode === 'paused' || agent?.matchId !== matchId) return;
      if (large) closeMap();
      propose({ order, name });
      showAdvisor();
    },
  );
  const groups = manual.open ? (manual.group ? [manual.group] : []) : autoGroups;
  const active = groups.find(g => g.id === selected) ?? groups[0];
  const draftBlocked = blocked && draft.trim() && 'question' in fieldReply(draft, groups, active);
  const intro = !fresh
    ? stale
      ? '等待新的战场快照。'
      : waiting
    : '提问会将本次问题和战局摘要发给模型。' + (battle.active ? '编组指令仍需手动确认。' : '');
  const authorized =
    !!battle.active && agent?.mode === 'control' && canTakeControl(feed, agent) && !battle.busy && !agent.bot?.error;
  const context = useRef<OrderContext | null>(null);
  const canIssue = fresh && viewMap && !large;
  const batch = useRef(0);
  // An interrupted batch must not resume after a brief pause, stale sample or bot switch.
  useLayoutEffect(
    () => () => {
      batch.current++;
    },
    [canIssue, authorized, battle.active?.id],
  );
  useLayoutEffect(() => {
    context.current = canIssue && authorized ? { feed, agent, groups, map } : null;
    return () => {
      context.current = null;
    };
  });
  const previousMode = useRef(agent?.mode);
  useLayoutEffect(() => {
    if (
      !fresh ||
      agent?.mode === 'paused' ||
      agent?.matchId !== matchId ||
      agent.bot?.error ||
      (previousMode.current === 'control' && agent.mode !== 'control')
    )
      propose(undefined);
    previousMode.current = agent?.mode;
  }, [fresh, agent?.mode, agent?.matchId, agent?.bot?.error, matchId]);
  useLayoutEffect(() => {
    propose(undefined);
    setReceipt('');
  }, [battle.active?.id]);
  useLayoutEffect(() => {
    update([]);
    setReceipt('');
  }, [profile?.id]);
  useLayoutEffect(() => {
    const row = selectedRow.current;
    const list = row?.parentElement;
    if (!row || !list || !canIssue) return;
    const ensureVisible = () => {
      const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (top < 0) list.scrollTop += top;
      else if (top + row.offsetHeight > list.clientHeight) list.scrollTop += top + row.offsetHeight - list.clientHeight;
    };
    const observer = new ResizeObserver(ensureVisible);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active?.id, canIssue]);
  const onEscape = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || e.repeat) return;
    if (large) closeMap();
    else if (drawer.isOpen) drawer.close();
    else if (pending) cancelOrder();
    else if (manual.aim || manual.saving) manual.cancel();
    else if (manual.open) manual.toggle();
  });
  useEffect(() => {
    if (!visible) expand(false);
    if (!viewMap) return;
    const close = (e: KeyboardEvent) => onEscape(e);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [large, visible, viewMap, docked]);
  useLayoutEffect(() => {
    const el = messages.current;
    if (!el || !canIssue) return;
    el.scrollTop = el.scrollHeight;
  }, [lines, pending, canIssue, latest?.answer?.text, latest?.error]);
  useLayoutEffect(() => {
    const el = messages.current;
    if (!el || !docked) return;
    let follow = true;
    const onScroll = () => {
      if (el.clientHeight) follow = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    };
    const observer = new ResizeObserver(() => {
      if (follow && el.clientHeight) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    el.addEventListener('scroll', onScroll);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', onScroll);
    };
  }, [docked, profile?.id]);
  function closeMap() {
    expand(false);
    requestAnimationFrame(() => mapButton.current?.focus());
  }
  function changeGroup(id: string) {
    if (pending && id !== pending.order.groupId) propose(undefined);
    select(id);
  }
  function append(from: ChatLine['from'], text: string, questionId?: string) {
    if (!profile && from === '手动指令') {
      setReceipt(text);
      return;
    }
    update(prev => [...prev.slice(-99), { from, text, time: report.elapsed, questionId }]);
  }
  function showAdvisor() {
    if (!profile) return;
    if (docked) drawer.open();
    else if (window.matchMedia('(max-width: 959px), (max-height: 620px)').matches)
      drawer.panel.current?.scrollIntoView({ block: 'end' });
  }
  function prepare(group: BattleGroup, task: string) {
    setReceipt('');
    if (!battle.active) {
      append('手动指令', '请先在对战中心选择并启动机器人。');
      showAdvisor();
      return;
    }
    changeGroup(group.id);
    const plan = planOrder(feed, group, task, map);
    if (typeof plan === 'string' || agent?.mode === 'paused' || agent?.matchId !== matchId) {
      propose(undefined);
      append('手动指令', typeof plan === 'string' ? plan : '请先恢复观察，再拟定指令。');
    } else {
      propose({ name: group.name, order: plan });
    }
    showAdvisor();
  }
  async function ask(question?: string) {
    const text = (question ?? draft).trim();
    if (!profile || !text || !snapshot || !canIssue || sending) return;
    const response = fieldReply(text, groups, active);
    if ('question' in response) {
      if (blocked) return;
      if (docked) drawer.open();
      propose(undefined);
      const id = crypto.randomUUID();
      if (await analysis.send({ type: 'ask', matchId, profileId: profile.id, id, question: response.question })) {
        append('我', text, id);
        if (question === undefined) edit(value => (value === draft ? '' : value));
      }
      return;
    }
    if (question === undefined) edit('');
    append('我', text);
    if ('answer' in response) {
      if (docked) drawer.open();
      propose(undefined);
      append('编组', response.answer);
    } else prepare(response.group, response.task);
  }
  function cancelOrder() {
    propose(undefined);
    if (profile) append('手动指令', '已取消指令。');
  }
  async function confirm() {
    if (!pending || sending || !context.current || active?.id !== pending.order.groupId) return;
    const { name, order } = pending;
    setSending(true);
    propose(undefined);
    try {
      const token = batch.current;
      const result = await executeOrder(order, () => (token === batch.current ? context.current : null));
      append('手动指令', name + ' · ' + result);
    } finally {
      setSending(false);
    }
  }
  const orderFeedback = (
    <>
      {pending && (
        <div className="field-confirm" role="group" aria-label="待确认指令">
          <strong>
            {pending.name} × {pending.order.count} · {pending.order.task}
          </strong>
          <p>{pending.order.description}。手动接管后，机器人不再调度这些单位。</p>
          {!authorized && <p>先点「启用自动指挥」，再确认下达。</p>}
          <button
            className="agent-button"
            data-tone="primary"
            disabled={!canIssue || !authorized || active?.id !== pending.order.groupId}
            onClick={() => void confirm()}
          >
            确认下达
          </button>
          <button className="agent-button" onClick={cancelOrder}>
            取消
          </button>
        </div>
      )}
      {sending && <p role="status">正在提交编组指令…</p>}
    </>
  );
  const { dock } = props;
  const clip = battle.library?.recording;
  const recording = clip?.matchId === matchId;
  const canRecord =
    fresh &&
    !!battle.active &&
    agent?.matchId === matchId &&
    agent.canObserve &&
    agent.mode !== 'paused' &&
    !agent.bot?.error;
  const recordButton = (
    <button
      type="button"
      className="match-record"
      aria-pressed={recording}
      aria-label={recording ? '结束录制' : '开始录制'}
      disabled={!recording && (battle.pending === 'record' || battle.busy || !canRecord || !!clip)}
      title={
        recording ? '结束录制并保存到对战记录' : canRecord ? '录制本局机器人决策' : '机器人运行且战场数据有效时可录制'
      }
      onClick={() => {
        if (recording) void battle.request({ type: 'finish-record', file: clip.file });
        else if (battle.active && canRecord) void battle.request({ type: 'record', id: battle.active.id, matchId });
      }}
    >
      {recording ? <Square size={13} fill="currentColor" /> : <CircleDot size={16} />}
      <span>{recording ? '结束录制' : '录制'}</span>
    </button>
  );
  const source = (
    <button className="connection" title="打开游戏设置" onClick={props.gameSettings}>
      {status.source === 'demo' ? '演示对局' : '实机对局'}
    </button>
  );
  return (
    <>
      {dock.size && (
        <div className="dock-title">
          <button title="返回对战中心" aria-label="返回对战中心" onClick={props.back}>
            <i className="brand-mark" />
            <span>RA3 Agent</span>
          </button>
          {recordButton}
          {source}
          <button onClick={() => dock.toggle(false)} title="恢复独立窗口">
            <PanelsTopLeft size={16} />
            独立窗口
          </button>
          <button onClick={() => window.ra3.gameDock('minimize')} aria-label="最小化">
            <Minus size={17} />
          </button>
          <button onClick={() => window.ra3.gameDock('close')} aria-label="关闭工作台">
            <X size={17} />
          </button>
        </div>
      )}
      <header className="battle-nav">
        {!dock.size && (
          <button className="return-home" onClick={props.back}>
            <ArrowLeft size={16} />
            对战中心
          </button>
        )}
        <nav aria-label="对战导航">
          {(Object.keys(tabs) as Tab[]).map(id => (
            <button
              key={id}
              aria-current={id === tab ? 'page' : undefined}
              onClick={() => {
                setTab(id);
                expand(false);
                window.scrollTo(0, 0);
              }}
            >
              {tabs[id]}
            </button>
          ))}
        </nav>
        {!dock.size && (
          <div className="connection-tools">
            {recordButton}
            {dock.available && (
              <button
                className="dock-toggle"
                title="一体化对战"
                aria-label="一体化对战"
                onClick={() => dock.toggle(true)}
              >
                <PanelsTopLeft size={16} />
                <span>一体化</span>
              </button>
            )}
            {source}
          </div>
        )}
      </header>
      <div className="battle-stage">
        {battle.library?.recordingError && (
          <p className="stale-note" role="alert">
            {battle.library.recordingError}
          </p>
        )}
        {stale && (
          <p className="stale-note" role="alert">
            快照已过期，当前显示上次观测。等待新快照后才能指挥。
          </p>
        )}
        <span className="sr-only" id="phase">
          {stale ? '快照已过期' : fresh ? '对局中' : waiting}
        </span>
        {tab !== 'logs' && <Resources {...props} inert={drawer.isOpen} />}
        <div
          hidden={tab !== 'command'}
          className="command-board"
          data-advisor={profile ? 'on' : 'off'}
          data-expanded={large}
          data-dragging={docked ? drawer.dragging : undefined}
          data-overlay={docked ? drawer.isOpen : undefined}
        >
          <div className="tactical-map" inert={drawer.isOpen}>
            {viewMap && (
              <MatchMapPanel
                matchId={matchId}
                map={map}
                snapshot={snapshot}
                objects={objects}
                cameraEnabled={fresh && status.source === 'native'}
                waiting={waiting}
                openMap={large ? undefined : () => expand(true)}
                groups={manual.open ? [] : groups}
                picker={manual.picker}
                selectedGroup={active?.id}
                selectGroup={changeGroup}
                onMapName={props.onMapName}
                expandRef={mapButton}
              />
            )}
            {large && (
              <button className="agent-button close-map" onClick={closeMap} autoFocus>
                收起地图
              </button>
            )}
          </div>
          <section hidden={large} inert={drawer.isOpen} className="field-groups" aria-label="我方编组">
            <h2>
              {manual.open ? '手动编组' : '我方编组'}
              <button
                className="bot-text-button manual-toggle"
                disabled={sending || (!fresh && !manual.open)}
                onClick={manual.toggle}
              >
                {manual.open ? '返回列表' : '框选编组'}
              </button>
              {!docked && profile && (
                <button className="bot-text-button" onClick={showAdvisor}>
                  查看参谋
                </button>
              )}
            </h2>
            {manual.open ? (
              (profile || (!pending && !sending)) && (
                <ControlGroups
                  control={manual}
                  mapReady={!!map}
                  blocked={!fresh || sending || !!pending}
                  canPlan={!!battle.active && agent?.mode !== 'paused' && agent?.matchId === matchId}
                />
              )
            ) : (
              <>
                <div className="group-rows">
                  {!groups.length && <p className="workspace-muted">{snapshot ? '暂无已识别单位' : waiting}</p>}
                  {groups.map((group, index) => (
                    <button
                      key={group.id}
                      ref={group === active ? selectedRow : null}
                      aria-pressed={group === active}
                      onClick={() => changeGroup(group.id)}
                    >
                      <span className="group-index">{index + 1}</span>
                      <span>
                        <strong>{group.name}</strong>
                        <small>
                          {group.squad ? group.unit : '按兵种'} × {group.count}
                        </small>
                      </span>
                      <span title={docked ? group.task : undefined}>{group.task}</span>
                    </button>
                  ))}
                </div>
                <div
                  className="group-actions"
                  role="group"
                  aria-label="编组指令"
                  hidden={!profile && (!!pending || sending)}
                >
                  {tasks.map(task => (
                    <button
                      key={task}
                      className="agent-button"
                      disabled={!fresh || !active || !battle.active || sending}
                      title={!battle.active ? '请先选择并启动机器人' : undefined}
                      onClick={() => {
                        if (!active) return;
                        if (profile) append('我', active.name + ' · ' + task);
                        prepare(active, task);
                      }}
                    >
                      {task}
                    </button>
                  ))}
                </div>
              </>
            )}
            {!profile && orderFeedback}
            {!profile && receipt && (
              <div className="order-receipt" role="status">
                <span>{receipt}</span>
                <button className="bot-text-button" aria-label="关闭指令回执" onClick={() => setReceipt('')}>
                  <X size={15} />
                </button>
              </div>
            )}
          </section>
          {!large && !dock.size && <Broadcasts items={report.events} />}
          {docked && profile && (
            <button
              className="advisor-backdrop"
              aria-label="收起战局参谋"
              tabIndex={-1}
              onMouseDown={e => e.preventDefault()}
              onClick={drawer.close}
            />
          )}
          <section ref={drawer.panel} hidden={large} className="field-advisor" aria-label="战局参谋">
            <header>
              {docked && profile && (
                <button
                  className="advisor-grip"
                  aria-label={drawer.isOpen ? '收起战局参谋' : '展开战局参谋'}
                  aria-controls="advisor-chat"
                  aria-expanded={drawer.isOpen}
                  title="拖动或按上下方向键展开、收起，按 Esc 收起"
                  {...drawer.handleProps}
                />
              )}
              <h2>
                <Headset size={18} />
                战局参谋
              </h2>
              <AdvisorSwitch advisor={analysis} sending={sending} />
              {docked && profile && (
                <button
                  className="advisor-toggle"
                  aria-controls="advisor-chat"
                  aria-expanded={drawer.isOpen}
                  aria-label={drawer.isOpen ? '收起对话' : '展开对话'}
                  title={drawer.isOpen ? '收起对话' : '展开对话'}
                  onClick={drawer.toggle}
                >
                  {drawer.isOpen ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
                </button>
              )}
            </header>
            {(!profile || !fresh) && analysis.error && <p role="alert">{analysis.error}</p>}
            {profile && collapsed && !pending && !sending && (
              <button
                className="advisor-preview"
                aria-controls="advisor-chat"
                aria-expanded="false"
                onClick={drawer.open}
              >
                <span>{fresh ? (latestReply(lines.at(-1), analysis) ?? intro) : intro}</span>
              </button>
            )}
            {profile && (
              <div className="field-chat" id="advisor-chat" ref={messages} tabIndex={0} hidden={collapsed}>
                <AdvisorPanel advisor={analysis} fresh={fresh} />
                {!lines.length && <p className="chat-intro">{intro}</p>}
                <div role="log" aria-label="参谋对话">
                  {lines.map((line, i) => (
                    <div key={line.questionId ?? i} className="chat-turn">
                      <div data-self={line.from === '我'} className="chat-line">
                        <small>
                          {line.from}　{clock(line.time)}
                        </small>
                        <p>{line.text}</p>
                      </div>
                      {line.questionId && (
                        <div className="chat-line" data-self="false">
                          <ModelReply reply={fresh ? view?.replies.find(r => r.id === line.questionId) : undefined} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {profile && orderFeedback}
            {profile && !pending && !sending && (
              <div className="field-suggestions">
                {['局势如何', '敌方动向', '经济状况'].map(q => (
                  <button key={q} className="agent-button" disabled={!fresh || !!blocked} onClick={() => void ask(q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            {profile && (
              <form
                className="field-composer"
                hidden={docked && !!pending}
                onSubmit={e => {
                  e.preventDefault();
                  void ask();
                }}
              >
                {docked && active && (
                  <span className="composer-group" title={active.name}>
                    {manual.open ? active.name : groups.indexOf(active) + 1 + ' 组'}
                  </span>
                )}
                <textarea
                  aria-label={battle.active ? '向参谋提问或下令' : '向参谋提问'}
                  rows={docked ? 1 : 2}
                  disabled={!fresh || sending}
                  maxLength={500}
                  value={draft}
                  placeholder={
                    stale
                      ? '快照过期，等待恢复'
                      : !battle.active
                        ? '向模型提问'
                        : docked
                          ? '向模型提问或下令'
                          : '向模型提问，或输入编组指令'
                  }
                  onChange={e => edit(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void ask();
                    }
                  }}
                />
                <div>
                  {!docked && active && (
                    <>
                      {!manual.open && <span className="group-index">{groups.indexOf(active) + 1}</span>}
                      <span>{active.name}</span>
                    </>
                  )}
                  <button
                    type="submit"
                    title="发送 (Enter)"
                    aria-label="发送"
                    className="agent-button"
                    data-tone="primary"
                    disabled={!fresh || sending || !draft.trim() || !!draftBlocked}
                  >
                    <ArrowUp size={18} />
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
        <div className="battle-detail" hidden={tab !== 'data'}>
          <FieldData status={status} snapshot={snapshot} waiting={waiting} roster={roster} />
        </div>
        <div className="battle-detail" hidden={tab !== 'logs'}>
          <RuntimeLog feed={feed} battle={battle} roster={roster} />
        </div>
      </div>
      {dock.size && (
        <section className="dock-bottom">
          <BattleBar battle={battle} feed={feed} setup={props.back}>
            <Resources {...props} metrics />
          </BattleBar>
          <div className="dock-events">
            <Broadcasts items={report.events} />
            <RecentCommands
              matchId={matchId}
              open={() => {
                setTab('logs');
                expand(false);
              }}
            />
          </div>
        </section>
      )}
    </>
  );
}

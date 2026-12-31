import { translatedLabels, tr, locale } from '../../i18n';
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
import { taskLabel, executeOrder, planOrder, tasks, type FieldOrder, type OrderContext } from '@/lib/field-order';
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
const number = (value?: number | null) => value?.toLocaleString(locale()) ?? '—';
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
          <time title={tr('battle.timeObserved')}>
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
              {tr('common.credits')}
            </dt>
            <dd id="credits" title={credit}>
              {credit}
            </dd>
          </div>
          <div title={tr('battle.netChangeOverTheLast60')}>
            <dt>
              <TrendingUp />
              <span className="credit-window">
                {report.windowSeconds ? tr('battle.netChange', { seconds: report.windowSeconds }) : tr('battle.net')}
              </span>
            </dt>
            <dd data-negative={delta != null && delta < 0} className="credit-change" title={change}>
              {change}
            </dd>
          </div>
          <div title={tr('battle.usageSupply')}>
            <dt>
              <Zap />
              {tr('common.power')}
            </dt>
            <dd
              id="power"
              title={tr('battle.usedSupplied', { consumed, generated })}
              data-negative={power && power.consumed > power.generated}
            >
              {consumed}
              <span> / {generated}</span>
            </dd>
          </div>
          <div>
            <dt>
              <Users />
              {tr('common.unitsLabel')}
            </dt>
            <dd id="unit-count" title={units}>
              {units}
            </dd>
          </div>
          <div>
            <dt>
              <Building2 />
              {tr('common.buildings')}
            </dt>
            <dd title={buildings}>{buildings}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

type ChatLine = { time: number; from: 'player' | 'group' | 'order'; text: string; questionId?: string };
type Proposal = { order: FieldOrder; name: string };
const tabs = translatedLabels({
  command: 'battle.commandCenter',
  data: 'common.fieldData',
  logs: 'common.activityLog',
});
type Tab = keyof typeof tabs;

function latestReply(line: ChatLine | undefined, { view, error }: ReturnType<typeof useBattleAdvisor>) {
  if (error) return error;
  if (line?.questionId) return replyPreview(view?.replies.find(r => r.id === line.questionId));
  if (line && line.from !== 'player') return line.text;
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
  const autoGroups = useMemo(() => battleGroups(snapshot, roster, agent), [snapshot, roster, agent, locale()]);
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
      ? tr('battle.waitingForANewSnapshot')
      : waiting
    : tr('battle.yourQuestionAndAMatchSummary') +
      (battle.active ? ' ' + tr('battle.groupOrdersRequireYourConfirmation') : '');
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
    if (!profile && from === 'order') {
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
      append('order', tr('battle.selectAndStartABotIn'));
      showAdvisor();
      return;
    }
    changeGroup(group.id);
    const plan = planOrder(feed, group, task, map);
    if (typeof plan === 'string' || agent?.mode === 'paused' || agent?.matchId !== matchId) {
      propose(undefined);
      append('order', typeof plan === 'string' ? plan : tr('battle.resumeObservationBeforePlanningAnOrder'));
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
        append('player', text, id);
        if (question === undefined) edit(value => (value === draft ? '' : value));
      }
      return;
    }
    if (question === undefined) edit('');
    append('player', text);
    if ('answer' in response) {
      if (docked) drawer.open();
      propose(undefined);
      append('group', response.answer);
    } else prepare(response.group, response.task);
  }
  function cancelOrder() {
    propose(undefined);
    if (profile) append('order', tr('battle.orderCanceled'));
  }
  async function confirm() {
    if (!pending || sending || !context.current || active?.id !== pending.order.groupId) return;
    const { name, order } = pending;
    setSending(true);
    propose(undefined);
    try {
      const token = batch.current;
      const result = await executeOrder(order, () => (token === batch.current ? context.current : null));
      append('order', name + ' · ' + result);
    } finally {
      setSending(false);
    }
  }
  const orderFeedback = (
    <>
      {pending && (
        <div className="field-confirm" role="group" aria-label={tr('battle.pendingOrder')}>
          <strong>
            {pending.name} × {pending.order.count} · {taskLabel(pending.order.task)}
          </strong>
          <p>
            {pending.order.description}
            {tr('battle.theBotWillStopControllingThese')}
          </p>
          {!authorized && <p>{tr('battle.enableAutoControlBeforeConfirming')}</p>}
          <button
            className="agent-button"
            data-tone="primary"
            disabled={!canIssue || !authorized || active?.id !== pending.order.groupId}
            onClick={() => void confirm()}
          >
            {tr('battle.confirmOrder')}
          </button>
          <button className="agent-button" onClick={cancelOrder}>
            {tr('common.cancel')}
          </button>
        </div>
      )}
      {sending && <p role="status">{tr('battle.submittingGroupOrder')}</p>}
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
      aria-label={recording ? tr('battle.stopRecording') : tr('battle.startRecording')}
      disabled={!recording && (battle.pending === 'record' || battle.busy || !canRecord || !!clip)}
      title={
        recording
          ? tr('battle.stopAndSaveToMatchHistory')
          : canRecord
            ? tr('battle.recordBotDecisionsForThisMatch')
            : tr('battle.requiresARunningBotAndFresh')
      }
      onClick={() => {
        if (recording) void battle.request({ type: 'finish-record', file: clip.file });
        else if (battle.active && canRecord) void battle.request({ type: 'record', id: battle.active.id, matchId });
      }}
    >
      {recording ? <Square size={13} fill="currentColor" /> : <CircleDot size={16} />}
      <span>{recording ? tr('battle.stopRecording') : tr('battle.record')}</span>
    </button>
  );
  const source = (
    <button className="connection" title={tr('battle.openGameSettings')} onClick={props.gameSettings}>
      {status.source === 'demo' ? tr('battle.demoMatch') : tr('battle.liveMatch')}
    </button>
  );
  return (
    <>
      {dock.size && (
        <div className="dock-title">
          <button
            title={tr('battle.backToBattleCenter')}
            aria-label={tr('battle.backToBattleCenter')}
            onClick={props.back}
          >
            <i className="brand-mark" />
            <span>RA3 Agent</span>
          </button>
          {recordButton}
          {source}
          <button onClick={() => dock.toggle(false)} title={tr('battle.restoreSeparateWindows')}>
            <PanelsTopLeft size={16} />
            {tr('battle.separateWindow')}
          </button>
          <button onClick={() => window.ra3.gameDock('minimize')} aria-label={tr('battle.minimize')}>
            <Minus size={17} />
          </button>
          <button onClick={() => window.ra3.gameDock('close')} aria-label={tr('battle.closeWorkbench')}>
            <X size={17} />
          </button>
        </div>
      )}
      <header className="battle-nav">
        {!dock.size && (
          <button className="return-home" onClick={props.back}>
            <ArrowLeft size={16} />
            {tr('common.battleCenter')}
          </button>
        )}
        <nav aria-label={tr('battle.matchNavigation')}>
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
                title={tr('common.dockGameWindow')}
                aria-label={tr('common.dockGameWindow')}
                onClick={() => dock.toggle(true)}
              >
                <PanelsTopLeft size={16} />
                <span>{tr('battle.dock')}</span>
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
            {tr('battle.snapshotExpiredShowingTheLastObservation')}
          </p>
        )}
        <span className="sr-only" id="phase">
          {stale ? tr('common.snapshotExpired') : fresh ? tr('common.inMatch') : waiting}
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
                {tr('battle.collapseMap')}
              </button>
            )}
          </div>
          <section hidden={large} inert={drawer.isOpen} className="field-groups" aria-label={tr('battle.myGroups')}>
            <h2>
              {manual.open ? tr('common.manualGroups') : tr('battle.myGroups')}
              <button
                className="bot-text-button manual-toggle"
                disabled={sending || (!fresh && !manual.open)}
                onClick={manual.toggle}
              >
                {manual.open ? tr('battle.backToList') : tr('battle.boxSelect')}
              </button>
              {!docked && profile && (
                <button className="bot-text-button" onClick={showAdvisor}>
                  {tr('battle.showAdvisor')}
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
                  {!groups.length && (
                    <p className="workspace-muted">{snapshot ? tr('battle.noUnitsIdentified') : waiting}</p>
                  )}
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
                          {group.squad ? group.unit : tr('battle.byType')} × {group.count}
                        </small>
                      </span>
                      <span title={docked ? group.task : undefined}>{group.task}</span>
                    </button>
                  ))}
                </div>
                <div
                  className="group-actions"
                  role="group"
                  aria-label={tr('battle.groupOrders')}
                  hidden={!profile && (!!pending || sending)}
                >
                  {tasks.map(task => (
                    <button
                      key={task}
                      className="agent-button"
                      disabled={!fresh || !active || !battle.active || sending}
                      title={!battle.active ? tr('battle.selectAndStartABotFirst') : undefined}
                      onClick={() => {
                        if (!active) return;
                        if (profile) append('player', active.name + ' · ' + taskLabel(task));
                        prepare(active, task);
                      }}
                    >
                      {taskLabel(task)}
                    </button>
                  ))}
                </div>
              </>
            )}
            {!profile && orderFeedback}
            {!profile && receipt && (
              <div className="order-receipt" role="status">
                <span>{receipt}</span>
                <button
                  className="bot-text-button"
                  aria-label={tr('battle.dismissReceipt')}
                  onClick={() => setReceipt('')}
                >
                  <X size={15} />
                </button>
              </div>
            )}
          </section>
          {!large && !dock.size && <Broadcasts items={report.events} />}
          {docked && profile && (
            <button
              className="advisor-backdrop"
              aria-label={tr('battle.hideAdvisor')}
              tabIndex={-1}
              onMouseDown={e => e.preventDefault()}
              onClick={drawer.close}
            />
          )}
          <section ref={drawer.panel} hidden={large} className="field-advisor" aria-label={tr('common.battleAdvisor')}>
            <header>
              {docked && profile && (
                <button
                  className="advisor-grip"
                  aria-label={drawer.isOpen ? tr('battle.hideAdvisor') : tr('battle.showAdvisorLabel')}
                  aria-controls="advisor-chat"
                  aria-expanded={drawer.isOpen}
                  title={tr('battle.dragOrUseTheUpAnd')}
                  {...drawer.handleProps}
                />
              )}
              <h2>
                <Headset size={18} />
                {tr('common.battleAdvisor')}
              </h2>
              <AdvisorSwitch advisor={analysis} sending={sending} />
              {docked && profile && (
                <button
                  className="advisor-toggle"
                  aria-controls="advisor-chat"
                  aria-expanded={drawer.isOpen}
                  aria-label={drawer.isOpen ? tr('battle.collapseChat') : tr('battle.expandChat')}
                  title={drawer.isOpen ? tr('battle.collapseChat') : tr('battle.expandChat')}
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
                <div role="log" aria-label={tr('battle.advisorChat')}>
                  {lines.map((line, i) => (
                    <div key={line.questionId ?? i} className="chat-turn">
                      <div data-self={line.from === 'player'} className="chat-line">
                        <small>
                          {tr(
                            ({ player: 'battle.you', group: 'battle.group', order: 'battle.manualOrder' } as const)[
                              line.from
                            ],
                          )}
                          　{clock(line.time)}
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
                {[tr('battle.matchOutlook'), tr('battle.enemyActivity'), tr('battle.economy')].map(q => (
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
                    {manual.open ? active.name : tr('groups.selectSlot', { slot: groups.indexOf(active) + 1 })}
                  </span>
                )}
                <textarea
                  aria-label={battle.active ? tr('battle.askTheAdvisorOrIssueAn') : tr('battle.askTheAdvisor')}
                  rows={docked ? 1 : 2}
                  disabled={!fresh || sending}
                  maxLength={500}
                  value={draft}
                  placeholder={
                    stale
                      ? tr('battle.snapshotExpiredWaitingForData')
                      : !battle.active
                        ? tr('battle.askTheModel')
                        : docked
                          ? tr('battle.askOrGiveAnOrder')
                          : tr('battle.askAQuestionOrEnterA')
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
                    title={tr('battle.sendEnter')}
                    aria-label={tr('battle.send')}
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

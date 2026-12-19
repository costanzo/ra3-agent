import { Fragment, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import type { Faction, Feed, Snapshot, Status } from '../feed';
import { namedUnitLabel, unitObservationId, type NamedUnit, type UnitRosterView } from '../unit-roster';
import { Card, CardHeader } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ProductionPanel } from '@/components/production-panel';
import { ProtocolPanel } from '@/components/protocol-panel';
import { UnitControlPanel } from '@/components/unit-control-panel';
import { ObjectPortrait } from '@/components/object-portrait';
import { BattleBar, BattleSetup, Settings } from '@/components/battle';
import { AdvisorPanel } from '@/components/advisor';
import { useBattle } from '@/lib/use-battle';
import { AgentControls } from '@/components/agent-controls';
import { CommandHistory } from '@/components/command-history';
import { BotManagerPage } from '@/components/bot-manager';
import { MatchMapPanel } from '@/components/match-map-panel';
import { emptyMap, MatchMapTracker, type MapObjects } from '@/lib/map-objects';

const phases: Record<Status['gamePhase'], string> = {
  waiting_for_game: '等待游戏',
  unknown: '未识别',
  menu: '游戏菜单',
  loading: '载入中',
  in_match: '对局中',
};
const connections: Record<Feed['connection'], string> = {
  connecting: '正在连接',
  disconnected: '启动器未连接',
  connected: '启动器已连接',
};

const counts = new Intl.NumberFormat('zh-CN');
const coordinate = new Intl.NumberFormat('zh-CN', {
  useGrouping: false,
  maximumFractionDigits: 0,
  signDisplay: 'negative',
});
const sampleTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

type PlayerData = Snapshot | NonNullable<Snapshot['allies']>[number];
type EnemyData = NonNullable<Snapshot['enemies']>[number];
type Unit = Snapshot['units'][number];
const visibilityLabels: Record<NonNullable<Unit['localVisibility']>, string> = {
  visible: '可见',
  hidden: '不可见',
  unknown: '未判定',
};
type Building = NonNullable<Snapshot['buildings']>[number];
type DetailTab = 'units' | 'buildings' | 'map';
const detailTabs = { units: '单位', buildings: '建筑', map: '地图建筑' } as const;
const playerDetailViews = ['units', 'buildings', 'map'] as const;
const enemyDetailViews = ['units', 'buildings'] as const;
const factionNames = { allies: '盟军', soviet: '苏联', japan: '旭日帝国' } satisfies Record<Faction, string>;

function useRa3Feed() {
  const [view, setView] = useState<{ feed: Feed; objects: MapObjects }>({
    feed: { connection: 'connecting' },
    objects: emptyMap,
  });

  useEffect(() => {
    const api = window.ra3;
    if (!api) return;

    let active = true;
    let receivedUpdate = false;
    const map = new MatchMapTracker();
    const receive = (feed: Feed) => setView({ feed, objects: map.receive(feed) });
    const unsubscribe = api.onFeedChanged(nextFeed => {
      if (!active) return;
      receivedUpdate = true;
      receive(nextFeed);
    });

    // A pushed feed takes precedence over the initial read if they overlap.
    void api.getFeed().then(
      currentFeed => {
        if (active && !receivedUpdate) receive(currentFeed);
      },
      () => {
        if (active && !receivedUpdate) receive({ connection: 'disconnected' });
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return view;
}

function useUnitRoster(): UnitRosterView | undefined {
  const [roster, setRoster] = useState<UnitRosterView>();
  useEffect(() => {
    const api = window.ra3;
    if (!api) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = api.onUnitRosterChanged(next => {
      receivedUpdate = true;
      if (active) setRoster(next);
    });
    void api.getUnitRoster().then(
      current => {
        if (active && !receivedUpdate) setRoster(current);
      },
      () => {},
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return roster;
}

const pages = { overview: '对局', map: '地图', bots: '机器人', settings: '设置' };
type Page = keyof typeof pages;

function MatchOverview() {
  const { feed, objects } = useRa3Feed();
  const roster = useUnitRoster();
  const battle = useBattle();
  const [page, setPage] = useState<Page>('overview');
  const [visitedBots, setVisitedBots] = useState(false);
  const main = useRef<HTMLElement>(null);
  function navigate(next: Page) {
    if (next === 'bots') setVisitedBots(true);
    setPage(next);
    window.scrollTo(0, 0);
    requestAnimationFrame(() => main.current?.focus({ preventScroll: true }));
  }
  const status = feed.connection === 'connected' ? feed.status : null;
  const currentRoster = roster?.matchId === status?.matchId ? roster : undefined;
  const snapshot = feed.connection === 'connected' ? feed.snapshot : null;
  const match = status?.gamePhase === 'in_match';
  const source = status?.source;
  const showSetup = !match || (!battle.active && battle.agent?.mode === 'paused');

  return (
    <>
      <header className="app-header">
        <div className="topbar">
          <div className="brand">
            <img src="../icon.png" alt="" />
            RA3 <span>Agent</span>
          </div>
          <nav aria-label="主导航">
            {(Object.keys(pages) as Page[]).map(key => (
              <button key={key} aria-current={page === key ? 'page' : undefined} onClick={() => navigate(key)}>
                {pages[key]}
              </button>
            ))}
          </nav>
          <button
            className="connection"
            id="connection"
            data-state={feed.connection}
            title="查看连接设置"
            onClick={() => navigate('settings')}
          >
            <span id="source-label" role="status">
              {status ? (source === 'demo' ? '演示已连接' : '实机已连接') : connections[feed.connection]}
            </span>
          </button>
        </div>
        <BattleBar feed={feed} battle={battle} />
      </header>
      <main ref={main} tabIndex={-1} aria-label={pages[page]}>
        {battle.error && (
          <div className="battle-error" role="alert">
            <span>{battle.error}</span>
            <button className="bot-text-button" onClick={battle.clearError}>
              关闭
            </button>
          </div>
        )}
        <div hidden={page !== 'overview'}>
          {showSetup && <BattleSetup battle={battle} feed={feed} manage={() => navigate('bots')} />}
          {!battle.active && (
            <details className="squad-tools">
              <summary>内置小队指挥</summary>
              <AgentControls roster={currentRoster} status={battle.agent} />
            </details>
          )}
          {match && (
            <PlayerOverview
              key={status.matchId}
              status={status}
              snapshot={snapshot}
              roster={currentRoster}
              waiting={waitingMessage(feed)}
              overview={
                <div className="battle-overview">
                  <div className="map-preview">
                    {page === 'overview' && (
                      <MatchMapPanel
                        snapshot={snapshot}
                        objects={objects}
                        source={source}
                        waiting={mapWaitingMessage(feed)}
                        openMap={() => navigate('map')}
                      />
                    )}
                  </div>
                  <div className="battle-updates">
                    {status.matchId && <AdvisorPanel key={status.matchId} matchId={status.matchId} />}
                    <CommandHistory />
                    {battle.active && <AgentControls roster={currentRoster} status={battle.agent} />}
                  </div>
                </div>
              }
            />
          )}
          {!match && (
            <div className="previous-orders">
              <CommandHistory hideEmpty />
            </div>
          )}
        </div>
        {visitedBots && (
          <div hidden={page !== 'bots'}>
            <h1>机器人管理</h1>
            <BotManagerPage feed={feed} battle={battle} />
          </div>
        )}
        {page === 'map' && (
          <section aria-label="对局地图">
            <MatchMapPanel
              key={status?.matchId ?? 'no-map'}
              snapshot={snapshot}
              objects={objects}
              source={source}
              waiting={mapWaitingMessage(feed)}
            />
            {!status && (
              <button className="agent-button" onClick={() => navigate('overview')}>
                前往对局
              </button>
            )}
          </section>
        )}
        {page === 'settings' && <Settings feed={feed} battle={battle} />}
      </main>
    </>
  );
}

function PlayerOverview({
  status,
  snapshot,
  waiting,
  roster,
  overview,
}: {
  overview: React.ReactNode;
  status: Status | null;
  snapshot: Snapshot | null;
  waiting: string;
  roster?: UnitRosterView;
}) {
  const [selectedPlayer, setSelectedPlayer] = useState<number | null>(null);
  const allies = snapshot?.allies ?? [];
  const enemies = snapshot?.enemies ?? [];
  const ally = allies.find(({ player }) => player.id === selectedPlayer);
  const enemy = enemies.find(({ playerId }) => playerId === selectedPlayer);
  const selectedId = enemy?.playerId ?? ally?.player.id ?? null;
  const currentCredits = ally ? ally.player.credits : (snapshot?.player.credits ?? status?.localPlayerCredits);
  const unitData = ally ?? snapshot;
  const unitNames = roster?.units.filter(unit => unit.ownerId === (enemy?.playerId ?? unitData?.player.id));
  const power = unitData?.player.power;
  const protocolPoints = unitData?.player.protocolPoints;
  const unitCount = enemy?.unitCount ?? unitData?.unitCount;
  const playerTabs = [
    { id: null, label: '我', color: snapshot?.player.color, faction: snapshot?.player.faction },
    ...allies.map(({ player }) => ({
      id: player.id,
      label: `玩家 ${player.id}`,
      color: player.color,
      faction: player.faction,
    })),
    ...enemies.map(({ playerId, color, faction }) => ({ id: playerId, label: `敌方 ${playerId}`, color, faction })),
  ];
  const hasTabs = playerTabs.length > 1 || !!(snapshot?.player.color || snapshot?.player.faction);

  return (
    <>
      {hasTabs && (
        <div className="player-tabs" role="tablist" aria-label="查看玩家" onKeyDown={navigateTabs}>
          {playerTabs.map(({ id: playerId, label, color, faction }) => (
            <button
              key={playerId ?? 'local'}
              id={playerTabId(playerId)}
              className="player-tab"
              type="button"
              role="tab"
              aria-controls="player-panel"
              aria-selected={playerId === selectedId}
              tabIndex={playerId === selectedId ? 0 : -1}
              onClick={() => setSelectedPlayer(playerId)}
            >
              {color && <span className="player-color" style={{ backgroundColor: color }} aria-hidden="true" />}
              {faction && (
                <img className="player-faction" src={`./faction-icons/${faction}.png`} alt={factionNames[faction]} />
              )}
              {label}
            </button>
          ))}
        </div>
      )}
      <div
        id={hasTabs ? 'player-panel' : undefined}
        role={hasTabs ? 'tabpanel' : undefined}
        aria-labelledby={hasTabs ? playerTabId(selectedId) : undefined}
        tabIndex={hasTabs ? 0 : undefined}
      >
        <Card className="metrics-panel gap-0 p-0 shadow-none">
          <dl className="metrics" data-enemy={!!enemy}>
            <div>
              <dt>对局状态</dt>
              <dd id="phase">{status ? phases[status.gamePhase] : '—'}</dd>
            </div>
            {!enemy && (
              <>
                <div>
                  <dt>资金</dt>
                  <dd id="credits" className="number">
                    {currentCredits == null ? '—' : counts.format(currentCredits)}
                  </dd>
                </div>
                <div>
                  <dt>电力（耗电 / 供电）</dt>
                  <dd
                    id="power"
                    className="power number"
                    data-low-power={power != null && power.consumed > power.generated}
                  >
                    {power ? `${counts.format(power.consumed)} / ${counts.format(power.generated)}` : '—'}
                  </dd>
                </div>
                <div>
                  <dt>协议点</dt>
                  <dd id="protocol-points" className="number">
                    {protocolPoints == null ? '—' : counts.format(protocolPoints)}
                  </dd>
                </div>
              </>
            )}
            <div>
              <dt>单位</dt>
              <dd id="unit-count" className="number">
                {unitCount == null ? '—' : counts.format(unitCount)}
              </dd>
            </div>
            {enemy && (
              <div>
                <dt>建筑</dt>
                <dd className="number">{enemy.buildingCount == null ? '—' : counts.format(enemy.buildingCount)}</dd>
              </div>
            )}
            <div>
              <dt>游戏构建</dt>
              <dd id="build" className="build">
                {status?.gameBuild ?? '—'}
              </dd>
            </div>
          </dl>
        </Card>
        {selectedId === null && overview}
        {snapshot && !enemy && (
          <ProtocolPanel
            key={`${snapshot.matchId}/${selectedId ?? 'local'}`}
            protocols={unitData?.player.protocols}
            snapshot={snapshot}
            local={selectedId === null}
            native={status?.source === 'native'}
          />
        )}
        {snapshot && enemy ? (
          <EnemyOverview key={enemy.playerId} snapshot={snapshot} enemy={enemy} unitNames={unitNames} />
        ) : (
          <UnitsPanel
            snapshot={snapshot}
            unitData={unitData}
            localPlayer={selectedId === null}
            source={status?.source}
            unitNames={unitNames}
            label={selectedId === null ? '我的单位' : `玩家 ${selectedId} 的单位`}
            waiting={waiting}
          />
        )}
      </div>
    </>
  );
}

function playerTabId(playerId: number | null): string {
  return `player-tab-${playerId ?? 'local'}`;
}

function navigateTabs(event: KeyboardEvent<HTMLDivElement>): void {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll('button'));
  const index = tabs.indexOf(event.target);
  let next: number;
  switch (event.key) {
    case 'ArrowLeft':
      next = (index + tabs.length - 1) % tabs.length;
      break;
    case 'ArrowRight':
      next = (index + 1) % tabs.length;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = tabs.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  tabs[next]?.focus();
  tabs[next]?.click();
}

function DetailTabs({
  views,
  view,
  onChange,
}: {
  views: readonly DetailTab[];
  view: DetailTab;
  onChange: (view: DetailTab) => void;
}) {
  return (
    <div className="detail-tabs" role="tablist" aria-label="战况类别" onKeyDown={navigateTabs}>
      {views.map(tab => (
        <button
          className="player-tab"
          id={`detail-tab-${tab}`}
          key={tab}
          type="button"
          role="tab"
          aria-selected={view === tab}
          aria-controls="detail-panel"
          tabIndex={view === tab ? 0 : -1}
          onClick={() => onChange(tab)}
        >
          {detailTabs[tab]}
        </button>
      ))}
    </div>
  );
}

function UnitsPanel({
  snapshot,
  unitData,
  localPlayer,
  source,
  label,
  waiting,
  unitNames,
}: {
  snapshot: Snapshot | null;
  unitData: PlayerData | null;
  localPlayer: boolean;
  source?: Status['source'];
  label: string;
  waiting: string;
  unitNames?: readonly NamedUnit[];
}) {
  const [view, setView] = useState<DetailTab>('units');

  return (
    <section aria-label="战况明细">
      <Card className="units gap-0 p-0 shadow-none">
        <CardHeader className="units-header">
          {unitData ? <DetailTabs views={playerDetailViews} view={view} onChange={setView} /> : <h2>战况明细</h2>}
          {snapshot && <SnapshotTime snapshot={snapshot} />}
        </CardHeader>
        {unitData ? (
          <div id="detail-panel" role="tabpanel" aria-labelledby={`detail-tab-${view}`} tabIndex={0}>
            {view === 'units' ? (
              <UnitGroups
                key={unitData.player.id}
                units={unitData.units}
                count={unitData.unitCount}
                label={label}
                unitNames={unitNames}
                localSnapshot={localPlayer ? snapshot : null}
                native={source === 'native'}
              />
            ) : view === 'buildings' ? (
              <BuildingTable
                key={`${snapshot?.matchId}/${unitData.player.id}`}
                buildings={unitData.buildings}
                count={unitData.buildingCount}
                label="玩家建筑"
                showProduction
                localSnapshot={localPlayer ? snapshot : null}
              />
            ) : (
              <BuildingTable buildings={snapshot?.mapBuildings} count={snapshot?.mapBuildingCount} label="地图建筑" />
            )}
          </div>
        ) : (
          <p id="notice" className="notice">
            {waiting}
          </p>
        )}
      </Card>
    </section>
  );
}

function SnapshotTime({ snapshot }: { snapshot: Snapshot }) {
  return (
    <span id="sample-info" className="sample-info" data-stale={snapshot.freshness === 'stale'}>
      {snapshot.freshness === 'stale' ? '快照已过期 · ' : '更新于 '}
      {sampleTime.format(new Date(snapshot.capturedAt))}
    </span>
  );
}

function EnemyOverview({
  snapshot,
  enemy,
  unitNames,
}: {
  snapshot: Snapshot;
  enemy: EnemyData;
  unitNames?: readonly NamedUnit[];
}) {
  const [view, setView] = useState<DetailTab>('units');
  const [showAllByView, setShowAllByView] = useState<Partial<Record<DetailTab, boolean>>>({});
  const showAll = showAllByView[view] ?? false;
  const units = showAll ? enemy.units : enemy.units.filter(unit => unit.localVisibility === 'visible');
  const buildings = showAll
    ? enemy.buildings
    : enemy.buildings?.filter(building => building.localVisibility === 'visible');
  const noVisibleRows = !showAll && (view === 'buildings' ? buildings?.length === 0 : units.length === 0);

  return (
    <section aria-label="敌方战况">
      <Card className="units gap-0 p-0 shadow-none">
        <CardHeader className="units-header">
          <DetailTabs views={enemyDetailViews} view={view} onChange={setView} />
          <div className="enemy-detail-actions">
            <label className="visibility-filter">
              <input
                type="checkbox"
                aria-controls="detail-panel"
                checked={showAll}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setShowAllByView(current => ({ ...current, [view]: checked }));
                }}
              />
              显示全部
            </label>
            <SnapshotTime snapshot={snapshot} />
          </div>
        </CardHeader>
        <div id="detail-panel" role="tabpanel" aria-labelledby={`detail-tab-${view}`} tabIndex={0}>
          {noVisibleRows ? (
            <p className="notice">当前没有可见的敌方{detailTabs[view]}。</p>
          ) : view === 'buildings' ? (
            <BuildingTable
              buildings={buildings}
              count={showAll ? enemy.buildingCount : buildings?.length}
              label="敌方建筑"
              showVisibility
            />
          ) : (
            <UnitGroups
              units={units}
              count={showAll ? enemy.unitCount : units.length}
              label="敌方单位"
              unitNames={unitNames}
              showVisibility
            />
          )}
        </div>
      </Card>
    </section>
  );
}

function UnitGroups({
  units,
  count,
  label,
  showVisibility = false,
  localSnapshot,
  native = false,
  unitNames = [],
}: {
  units: Unit[];
  count: number;
  label: string;
  showVisibility?: boolean;
  localSnapshot?: Snapshot | null;
  native?: boolean;
  unitNames?: readonly NamedUnit[];
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const instanceId = (unit: Unit) => (native ? unit.nativeId?.toString() : unit.control?.instanceId);
  const hasExpandedUnit = units.some(unit => instanceId(unit) === expanded);
  useEffect(() => {
    if (!hasExpandedUnit) setExpanded(null);
  }, [hasExpandedUnit]);

  const names = new Map(unitNames.map(unit => [unit.id, unit]));
  const rosterOnly = unitNames.filter(unit => unit.present && !unit.detailed);
  const showNames = !!localSnapshot || names.size > 0;
  const columnCount = 3 + Number(showNames) + Number(showVisibility) + Number(!!localSnapshot);
  if (units.length === 0 && !rosterOnly.length) {
    return <p className="notice">{count ? '暂时没有可显示的单位坐标。' : '当前没有已识别单位。'}</p>;
  }

  const groups = new Map<string, Unit[]>();
  for (const unit of units) {
    // Land and naval template variants share the same in-game unit name.
    const name = unit.name === '?' ? unit.typeId : unit.name;
    const group = groups.get(name);
    if (group) group.push(unit);
    else groups.set(name, [unit]);
  }

  return (
    <>
      <ul className="unit-groups" aria-label={label}>
        {Array.from(groups, ([name, group]) => (
          <li key={name}>
            <details className="unit-group">
              <summary className="unit-group-trigger">
                <span className="unit-group-chevron" aria-hidden="true" />
                <ObjectPortrait typeId={group[0].typeId} showPlaceholder />
                <span className="unit-group-name">{name}</span>
                <span className="unit-group-count number">{counts.format(group.length)} 个</span>
              </summary>
              <div className="unit-group-details">
                <Table aria-label={`${name}明细`}>
                  <TableHeader>
                    <TableRow>
                      {showNames && <TableHead scope="col">姓名</TableHead>}
                      <TableHead scope="col">血量</TableHead>
                      <TableHead scope="col" className="object-detail">
                        当前模式
                      </TableHead>
                      {showVisibility && (
                        <TableHead scope="col" className="object-detail">
                          可见性
                        </TableHead>
                      )}
                      <TableHead scope="col">坐标</TableHead>
                      {localSnapshot && <TableHead scope="col">操作</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {group.map((unit, index) => {
                      const id = instanceId(unit);
                      const observationId = unitObservationId(unit);
                      const named =
                        observationId && (!showVisibility || unit.localVisibility === 'visible')
                          ? names.get(observationId)
                          : undefined;
                      const displayName = named ? namedUnitLabel(named) : name;
                      const isExpanded = id === expanded;
                      const triggerId = id === undefined ? undefined : `unit-trigger-${id}`;
                      const panelId = `unit-panel-${id}`;
                      const containment =
                        unit.containment === 'garrisoned' ? '驻防中' : unit.containment ? '搭乘中' : undefined;
                      return (
                        <Fragment key={observationId ?? id ?? index}>
                          <TableRow data-expanded={isExpanded || undefined}>
                            {showNames && <TableCell className="unit-name">{named?.name ?? '—'}</TableCell>}
                            <HealthCell health={unit.health} />
                            <TableCell className="object-detail">
                              {containment ? (
                                <span className="unit-containment">{containment}</span>
                              ) : (
                                (unit.weaponMode ?? '—')
                              )}
                            </TableCell>
                            {showVisibility && <VisibilityCell visibility={unit.localVisibility} />}
                            <PositionCell position={unit.position} />
                            {localSnapshot && (
                              <TableCell className="unit-action-cell">
                                <button
                                  id={triggerId}
                                  type="button"
                                  className="unit-action-button"
                                  disabled={id === undefined}
                                  aria-label={`操作${displayName}，坐标 ${formatPosition(unit.position)}`}
                                  aria-expanded={isExpanded}
                                  aria-controls={isExpanded ? panelId : undefined}
                                  title={containment ?? (id === undefined ? '该单位暂时无法操作' : undefined)}
                                  onClick={() => setExpanded(isExpanded ? null : (id ?? null))}
                                >
                                  {isExpanded ? '收起' : '操作'}
                                </button>
                              </TableCell>
                            )}
                          </TableRow>
                          {isExpanded && localSnapshot && (
                            <TableRow className="unit-control-row">
                              <TableCell colSpan={columnCount}>
                                <UnitControlPanel
                                  id={panelId}
                                  name={displayName}
                                  unit={unit}
                                  native={native}
                                  snapshot={localSnapshot}
                                  onClose={() => {
                                    setExpanded(null);
                                    if (triggerId) document.getElementById(triggerId)?.focus();
                                  }}
                                />
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </details>
          </li>
        ))}
      </ul>
      {rosterOnly.length > 0 && (
        <details className="roster-extra">
          <summary>其余 {counts.format(rosterOnly.length)} 个已识别单位</summary>
          <ul>
            {rosterOnly.map(unit => (
              <li key={unit.id}>{namedUnitLabel(unit)}</li>
            ))}
          </ul>
        </details>
      )}
      {count > units.length && (
        <p className="unit-limit">
          可查看 {units.length} / {count} 个单位的明细
        </p>
      )}
    </>
  );
}

function BuildingTable({
  buildings,
  count,
  label,
  showProduction = false,
  showVisibility = false,
  localSnapshot,
}: {
  buildings: Building[] | undefined;
  count?: number;
  label: string;
  showProduction?: boolean;
  showVisibility?: boolean;
  localSnapshot?: Snapshot | null;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const hasExpandedBuilding = buildings?.some(building => buildingKey(building) === expanded);
  useEffect(() => {
    if (!hasExpandedBuilding) setExpanded(null);
  }, [hasExpandedBuilding]);

  if (!buildings) return <p className="notice">建筑数据暂不可用。</p>;
  if (buildings.length === 0) {
    return <p className="notice">{count ? '暂时没有可显示的建筑坐标。' : '当前没有已识别建筑。'}</p>;
  }

  return (
    <>
      <Table aria-label={label}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">名称</TableHead>
            <TableHead scope="col">血量</TableHead>
            {showProduction && (
              <TableHead scope="col" className="object-detail">
                生产队列
              </TableHead>
            )}
            {showVisibility && (
              <TableHead scope="col" className="object-detail">
                可见性
              </TableHead>
            )}
            <TableHead scope="col">坐标</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {buildings.map((building, index) => {
            const key = buildingKey(building);
            const canExpand =
              !!localSnapshot &&
              (building.production !== null || !!building.trainable?.length || !!building.nativeControl);
            const isExpanded = canExpand && expanded === key;
            const name = building.name === '?' ? building.typeId : building.name;
            const nameWithPortrait = (
              <span className="building-name">
                <ObjectPortrait typeId={building.typeId} showPlaceholder />
                <span>{name}</span>
              </span>
            );
            const triggerId = `building-trigger-${index}`;
            const panelId = `building-panel-${index}`;
            return (
              <Fragment key={key}>
                <TableRow data-expanded={isExpanded || undefined}>
                  <TableCell className={canExpand ? 'building-name-cell' : undefined} title={building.typeId}>
                    {canExpand ? (
                      <button
                        id={triggerId}
                        type="button"
                        className="building-trigger"
                        aria-expanded={isExpanded}
                        aria-controls={isExpanded ? panelId : undefined}
                        aria-label={`${name}，坐标 ${formatPosition(building.position)}`}
                        onKeyDown={event => {
                          if (event.key === 'Escape' && isExpanded) setExpanded(null);
                        }}
                        onClick={() => setExpanded(isExpanded ? null : key)}
                      >
                        <span className="unit-group-chevron" aria-hidden="true" />
                        {nameWithPortrait}
                      </button>
                    ) : (
                      nameWithPortrait
                    )}
                  </TableCell>
                  <HealthCell health={building.health} />
                  {showProduction && (
                    <TableCell className="object-detail">
                      <ProductionQueue items={building.production} summaryOnly={!!localSnapshot} />
                    </TableCell>
                  )}
                  {showVisibility && <VisibilityCell visibility={building.localVisibility} />}
                  <PositionCell position={building.position} />
                </TableRow>
                {isExpanded && localSnapshot && (
                  <TableRow className="building-detail-row">
                    <TableCell colSpan={3 + Number(showProduction) + Number(showVisibility)}>
                      <ProductionPanel
                        id={panelId}
                        building={building}
                        snapshot={localSnapshot}
                        onClose={() => {
                          setExpanded(null);
                          document.getElementById(triggerId)?.focus();
                        }}
                      />
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      {count !== undefined && count > buildings.length && (
        <p className="unit-limit">
          已显示 {buildings.length} / {count} 个建筑
        </p>
      )}
    </>
  );
}

function buildingKey(building: Building): string {
  const { x, y, z } = building.position;
  return building.instanceId ?? `${building.typeId}/${x}/${y}/${z}`;
}

function HealthCell({ health }: { health: Unit['health'] }) {
  return (
    <TableCell className="number">
      {health ? (
        <span data-low-health={health.current / health.max <= 0.3}>
          {counts.format(Math.round(health.current))} / {counts.format(Math.round(health.max))}
        </span>
      ) : (
        '—'
      )}
    </TableCell>
  );
}

function VisibilityCell({ visibility = 'unknown' }: { visibility?: Unit['localVisibility'] }) {
  return (
    <TableCell className="object-detail" data-visibility={visibility}>
      {visibilityLabels[visibility]}
    </TableCell>
  );
}

function formatPosition({ x, y, z }: Unit['position']): string {
  return `(${[x, y, z].map(value => coordinate.format(value)).join(', ')})`;
}

function PositionCell({ position }: { position: Unit['position'] }) {
  return <TableCell className="position">{formatPosition(position)}</TableCell>;
}

function ProductionQueue({ items, summaryOnly = false }: { items: Building['production']; summaryOnly?: boolean }) {
  if (!items) return '—';
  if (items.length === 0) return '空闲';
  const [first, ...remaining] = items;
  if (remaining.length === 0) return <ProductionLabel item={first} />;
  const summary = (
    <>
      <ProductionLabel item={first} /> <span className="queue-rest">+{remaining.length}</span>
    </>
  );
  if (summaryOnly) return summary;
  return (
    <details className="production-queue">
      <summary>{summary}</summary>
      <ol start={2}>
        {remaining.map((item, index) => (
          <li key={index}>
            <ProductionLabel item={item} />
          </li>
        ))}
      </ol>
    </details>
  );
}

function ProductionLabel({ item }: { item: NonNullable<Building['production']>[number] }) {
  const name = item.name ?? item.typeId;
  const progress = item.progress == null ? name : `${name} · ${Math.round(item.progress)}%`;
  return (
    <span className="queue-item">
      <ObjectPortrait typeId={item.typeId} />
      <span>{item.state === 'paused' ? `${progress} · 已暂停` : progress}</span>
    </span>
  );
}

function waitingMessage(feed: Feed): string {
  if (feed.connection === 'connecting') return '正在连接本地启动器…';
  if (feed.connection === 'disconnected') return '在「对局」中准备对战，连接后即可查看地图。';
  if (feed.status.buildSupport === 'unsupported') return '当前游戏构建暂未适配。';
  if (feed.status.gamePhase === 'waiting_for_game') return '等待 Windows 上的红色警戒 3 游戏进程。';
  if (feed.status.source === 'native' && feed.status.gamePhase === 'unknown') {
    return '已检测到游戏进程，当前对局状态待确认。';
  }
  if (feed.status.gamePhase === 'in_match') {
    if (feed.snapshotReason === 'capture_unavailable') {
      return feed.status.localPlayerCredits === undefined ? '实时资金和单位数据尚不可用。' : '单位数据尚不可用。';
    }
    return feed.snapshotReason === 'temporarily_unavailable'
      ? '暂时无法取得当前快照。'
      : '正在等待当前对局的第一份快照。';
  }
  return '进入对局后会显示资金和单位。';
}

function mapWaitingMessage(feed: Feed): string {
  if (feed.connection === 'connected') {
    if (feed.status.gamePhase === 'menu') return '游戏菜单 · 等待进入对局';
    if (feed.status.gamePhase === 'loading') return '地图载入中…';
    if (feed.status.gamePhase === 'in_match') return '正在等待对局快照…';
  }
  return waitingMessage(feed);
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');
createRoot(root).render(<MatchOverview />);

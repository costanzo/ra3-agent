import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useState } from 'react';
import type { Faction, Snapshot, Status } from '../../feed';
import { namedUnitLabel, unitObservationId, type NamedUnit, type UnitRosterView } from '../../unit-roster';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ProductionPanel } from '@/components/production-panel';
import { ProtocolPanel } from '@/components/protocol-panel';
import { UnitControlPanel } from '@/components/unit-control-panel';
import { ObjectPortrait } from '@/components/object-portrait';

const counts = new Intl.NumberFormat('zh-CN');
const coordinate = new Intl.NumberFormat('zh-CN', {
  useGrouping: false,
  maximumFractionDigits: 0,
  signDisplay: 'negative',
});
const sampleTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

type Unit = Snapshot['units'][number];
type Building = NonNullable<Snapshot['buildings']>[number];
type DetailTab = 'units' | 'buildings' | 'map';
const detailTabs = { units: '单位', buildings: '建筑', map: '地图建筑' } as const;
const playerDetailViews = ['units', 'buildings', 'map'] as const;
const factionNames = { allies: '盟军', soviet: '苏联', japan: '旭日帝国' } satisfies Record<Faction, string>;

type FieldProps = {
  status: Status | null;
  snapshot: Snapshot | null;
  waiting: string;
  roster?: UnitRosterView;
};

export function FieldData({ status, snapshot, waiting, roster }: FieldProps) {
  const [view, setView] = useState<DetailTab>('units');
  const [side, setSide] = useState('both');
  const [query, setQuery] = useState('');
  if (!snapshot || snapshot.matchId !== status?.matchId)
    return (
      <p id="notice" className="notice">
        {waiting}
      </p>
    );

  const search = query.trim().toLowerCase();
  const allies = snapshot.allies ?? [];
  const ally = allies.find(({ player }) => side === 'ally-' + player.id);
  const owner = ally ?? snapshot;
  const canOperate = !ally && snapshot.freshness === 'fresh' && status.snapshotState === 'fresh';
  const native = status?.source === 'native';
  const names = roster?.matchId === snapshot.matchId ? roster.units : [];
  const enemies = snapshot.enemies;
  const both = side === 'both' && view !== 'map';
  return (
    <section className="field-data" aria-label="战场数据">
      <div className="field-toolbar">
        <DetailTabs views={playerDetailViews} view={view} onChange={setView} />
        {view !== 'map' && (
          <select aria-label="阵营" value={side} onChange={event => setSide(event.currentTarget.value)}>
            <option value="both">双方</option>
            <option value="friendly">我方</option>
            <option value="enemy">可见敌方</option>
            {allies.map(({ player }) => (
              <option key={player.id} value={'ally-' + player.id}>
                盟友 {player.id}
              </option>
            ))}
            {!ally && side.startsWith('ally-') && <option value={side}>盟友数据暂不可用</option>}
          </select>
        )}
        <input
          type="search"
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          aria-label="按名称搜索"
          placeholder="按名称搜索"
        />
      </div>
      <div id="detail-panel" role="tabpanel" aria-labelledby={'detail-tab-' + view} tabIndex={0} data-both={both}>
        {view === 'map' ? (
          <ObjectList title="地图建筑" rows={snapshot.mapBuildings} total={snapshot.mapBuildingCount} search={search}>
            {(buildings, label) => <BuildingTable buildings={buildings} label={label} />}
          </ObjectList>
        ) : (
          <>
            {side !== 'enemy' &&
              (side.startsWith('ally-') && !ally ? (
                <p className="notice">盟友数据暂不可用。</p>
              ) : (
                <section key={owner.player.id} aria-label="战况明细">
                  <PlayerList
                    view={view}
                    search={search}
                    title={ally ? '盟友 ' + owner.player.id : '我方'}
                    data={owner}
                    names={names}
                    localSnapshot={canOperate ? snapshot : undefined}
                    native={native}
                  />
                  <div className="field-facts">
                    {ally && (
                      <>
                        <span>资金 {owner.player.credits?.toLocaleString('zh-CN') ?? '—'}</span>
                        <span>
                          电力{' '}
                          {owner.player.power
                            ? owner.player.power.consumed + ' / ' + owner.player.power.generated
                            : '—'}
                        </span>
                      </>
                    )}
                    <span>协议点 {owner.player.protocolPoints ?? '—'}</span>
                  </div>
                  <ProtocolPanel
                    protocols={owner.player.protocols}
                    snapshot={snapshot}
                    local={canOperate}
                    native={native}
                  />
                </section>
              ))}
            {(both || side === 'enemy') && (
              <section className="field-enemies" aria-label="敌方战况">
                {enemies?.length ? (
                  enemies.map(enemy => (
                    <PlayerList
                      key={enemy.playerId}
                      view={view}
                      search={search}
                      title={enemies.length === 1 ? '可见敌方' : '可见敌方 ' + enemy.playerId + ' · '}
                      data={enemy}
                      names={names}
                    />
                  ))
                ) : (
                  <p className="notice">{enemies ? '当前没有敌方玩家。' : '敌方数据暂不可用。'}</p>
                )}
              </section>
            )}
          </>
        )}
      </div>
      <div className="field-facts">
        <SnapshotTime snapshot={snapshot} />
        {status?.gameBuild && <span>游戏构建 {status.gameBuild}</span>}
      </div>
    </section>
  );
}

type PlayerData = Snapshot | NonNullable<Snapshot['allies']>[number] | NonNullable<Snapshot['enemies']>[number];

function PlayerList({
  view,
  search,
  title,
  data,
  names,
  localSnapshot,
  native,
}: {
  view: 'units' | 'buildings';
  search: string;
  title: string;
  data: PlayerData;
  names: readonly NamedUnit[];
  localSnapshot?: Snapshot;
  native?: boolean;
}) {
  const enemy = 'playerId' in data;
  const player = enemy ? data : data.player;
  const label = title + detailTabs[view];
  if (view === 'buildings') {
    const buildings = enemy ? data.buildings?.filter(b => b.localVisibility === 'visible') : data.buildings;
    return (
      <ObjectList
        key={view}
        title={label}
        player={player}
        enemy={enemy}
        rows={buildings}
        total={enemy ? buildings?.length : data.buildingCount}
        search={search}
      >
        {(group, name) => (
          <BuildingTable label={name} buildings={group} showProduction={!enemy} localSnapshot={localSnapshot} />
        )}
      </ObjectList>
    );
  }
  const units = enemy ? data.units.filter(u => u.localVisibility === 'visible') : data.units;
  const owner = enemy ? data.playerId : data.player.id;
  const playerNames = names.filter(unit => unit.ownerId === owner);
  const byId = new Map(playerNames.map(unit => [unit.id, unit]));
  // Never expose roster-only identities, counts or names of unseen enemies.
  const extra = enemy
    ? []
    : playerNames.filter(unit => unit.present && !unit.detailed && namedUnitLabel(unit).toLowerCase().includes(search));
  return (
    <>
      <ObjectList
        key={view}
        title={label}
        player={player}
        enemy={enemy}
        rows={units}
        total={enemy ? units.length : data.unitCount}
        search={search}
        unitName={unit => byId.get(unitObservationId(unit) ?? '')?.name}
      >
        {(group, name) => (
          <UnitTable label={name} units={group} names={byId} native={native} localSnapshot={localSnapshot} />
        )}
      </ObjectList>
      {extra.length > 0 && (
        <details className="roster-extra">
          <summary>其余 {counts.format(extra.length)} 个已识别单位</summary>
          <ul>
            {extra.map(unit => (
              <li key={unit.id}>{namedUnitLabel(unit)}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function ObjectList<T extends Unit | Building>({
  title,
  player,
  enemy,
  rows,
  total,
  search,
  unitName,
  children,
}: {
  title: string;
  player?: { color?: string; faction?: Faction };
  enemy?: boolean;
  rows: T[] | undefined;
  total?: number;
  search: string;
  unitName?: (row: T) => string | undefined;
  children: (group: T[], name: string) => ReactNode;
}) {
  const matches = rows?.filter(
    row =>
      !search ||
      row.name.toLowerCase().includes(search) ||
      row.typeId.toLowerCase().includes(search) ||
      unitName?.(row)?.toLowerCase().includes(search),
  );
  // Group template variants by their shared in-game name.
  const groups = new Map<string, T[]>();
  for (const row of matches ?? []) {
    const name = row.name === '?' ? row.typeId : row.name;
    const group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  const count = search ? matches?.length : (total ?? rows?.length);
  return (
    <section aria-label={title} className="units">
      <h2>
        {player?.color && (
          <span className="player-color" style={{ backgroundColor: player.color }} aria-hidden="true" />
        )}
        {player?.faction && (
          <img
            className="player-faction"
            src={'./faction-icons/' + player.faction + '.png'}
            alt={factionNames[player.faction]}
          />
        )}
        {title}{' '}
        <span className="number" data-enemy={enemy}>
          {count == null ? '—' : counts.format(count)}
        </span>
      </h2>
      {!matches ? (
        <p className="notice">数据暂不可用。</p>
      ) : matches.length === 0 ? (
        <p className="notice">{search ? '没有匹配结果。' : count ? '暂时没有可显示的坐标。' : '暂无' + title + '。'}</p>
      ) : (
        <>
          <div className="field-labels" aria-hidden="true">
            <span>名称</span>
            <span>受损</span>
            <span>总数</span>
          </div>
          <ul className="unit-groups" aria-label={title}>
            {Array.from(groups, ([name, group]) => {
              const damaged = group.filter(row => row.health && row.health.current < row.health.max).length;
              const missing = group.some(row => !row.health);
              const mode = 'weaponMode' in group[0] ? group[0].weaponMode : undefined;
              const sameMode = mode && group.every(row => 'weaponMode' in row && row.weaponMode === mode);
              return (
                <li key={name}>
                  <details className="unit-group">
                    <summary className="unit-group-trigger">
                      <span className="unit-group-chevron" aria-hidden="true" />
                      <ObjectPortrait
                        typeId={group[0].typeId}
                        weaponMode={sameMode ? mode : undefined}
                        showPlaceholder
                      />
                      <span className="unit-group-name">{name}</span>
                      <span className="number" data-damaged={damaged > 0} title={missing ? '部分血量未知' : '受损'}>
                        <span className="sr-only">受损</span>
                        {missing ? (damaged ? damaged + '+' : '—') : damaged}
                      </span>
                      <span className="unit-group-count number">
                        <span className="sr-only">总数</span>
                        {counts.format(group.length)}
                      </span>
                    </summary>
                    <div className="unit-group-details">{children(group, name + '明细')}</div>
                  </details>
                </li>
              );
            })}
          </ul>
          {count !== undefined && count > matches.length && (
            <p className="unit-limit">
              可查看 {matches.length} / {count} 项明细
            </p>
          )}
        </>
      )}
    </section>
  );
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

function SnapshotTime({ snapshot }: { snapshot: Snapshot }) {
  return (
    <span id="sample-info" className="sample-info" data-stale={snapshot.freshness === 'stale'}>
      {snapshot.freshness === 'stale' ? '快照已过期 · ' : '更新于 '}
      {sampleTime.format(new Date(snapshot.capturedAt))}
    </span>
  );
}

function UnitTable({
  units,
  label,
  names,
  localSnapshot,
  native = false,
}: {
  units: Unit[];
  label: string;
  names: Map<string, NamedUnit>;
  localSnapshot?: Snapshot;
  native?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const instanceId = (unit: Unit) => (native ? unit.nativeId?.toString() : unit.control?.instanceId);
  const hasExpandedUnit = units.some(unit => instanceId(unit) === expanded);
  useEffect(() => {
    if (!hasExpandedUnit) setExpanded(null);
  }, [hasExpandedUnit]);

  const showNames = !!localSnapshot || units.some(unit => names.has(unitObservationId(unit) ?? ''));
  const columnCount = 3 + Number(showNames) + Number(!!localSnapshot);
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          {showNames && <TableHead scope="col">姓名</TableHead>}
          <TableHead scope="col">血量</TableHead>
          <TableHead scope="col" className="object-detail">
            当前模式
          </TableHead>
          <TableHead scope="col">坐标</TableHead>
          {localSnapshot && <TableHead scope="col">操作</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {units.map((unit, index) => {
          const id = instanceId(unit);
          const observationId = unitObservationId(unit);
          const named = observationId ? names.get(observationId) : undefined;
          const displayName = named ? namedUnitLabel(named) : unit.name;
          const isExpanded = id === expanded;
          const triggerId = id === undefined ? undefined : `unit-trigger-${id}`;
          const panelId = `unit-panel-${id}`;
          return (
            <Fragment key={observationId ?? id ?? index}>
              <TableRow data-expanded={isExpanded || undefined}>
                {showNames && <TableCell className="unit-name">{named?.name ?? '—'}</TableCell>}
                <HealthCell health={unit.health} />
                <TableCell className="object-detail">
                  <UnitMode unit={unit} />
                </TableCell>
                <PositionCell position={unit.position} facing={unit.containment ? undefined : unit.facing} />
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
                      title={containmentLabel(unit) ?? (id === undefined ? '该单位暂时无法操作' : undefined)}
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
  );
}

function BuildingTable({
  buildings,
  label,
  showProduction = false,
  localSnapshot,
}: {
  buildings: Building[];
  label: string;
  showProduction?: boolean;
  localSnapshot?: Snapshot;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const hasExpandedBuilding = buildings.some(building => buildingKey(building) === expanded);
  useEffect(() => {
    if (!hasExpandedBuilding) setExpanded(null);
  }, [hasExpandedBuilding]);

  return (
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
          <TableHead scope="col">坐标</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {buildings.map(building => {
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
          const triggerId = `building-trigger-${key}`;
          const panelId = `building-panel-${key}`;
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
                <PositionCell position={building.position} />
              </TableRow>
              {isExpanded && localSnapshot && (
                <TableRow className="building-detail-row">
                  <TableCell colSpan={3 + Number(showProduction)}>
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

function formatPosition({ x, y, z }: Unit['position']): string {
  return `(${[x, y, z].map(value => coordinate.format(value)).join(', ')})`;
}

function containmentLabel(unit: Unit) {
  return unit.containment === 'garrisoned' ? '驻防中' : unit.containment ? '搭乘中' : undefined;
}

function UnitMode({ unit }: { unit: Unit }) {
  const containment = containmentLabel(unit);
  if (containment) return <span className="unit-containment">{containment}</span>;
  const state = unit.submerged ? '潜航' : unit.airborne ? '空中目标' : undefined;
  const mode = unit.weaponMode;
  return (
    <>
      {mode ?? state ?? '—'}
      {mode && state && mode !== state && <span className="unit-pose">{state}</span>}
    </>
  );
}

function PositionCell({ position, facing }: Pick<Unit, 'position' | 'facing'>) {
  return (
    <TableCell className="position">
      {formatPosition(position)}
      {facing !== undefined && Number.isFinite(facing) && (
        <span className="unit-pose">机体朝向 {coordinate.format((facing * 180) / Math.PI)}°</span>
      )}
    </TableCell>
  );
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

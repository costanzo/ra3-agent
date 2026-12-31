import { unitDisplay, callsign, gameName } from '../../i18n/game';
import { translatedLabels, tr, locale, numberFormat, timeFormat } from '../../i18n';
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useState } from 'react';
import type { Faction, Snapshot, Status } from '../../feed';
import { lowHealthRatio } from '../../map-health';
import { unitObservationId, type NamedUnit, type UnitRosterView } from '../../unit-roster';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ProductionPanel } from '@/components/production-panel';
import { ProtocolPanel } from '@/components/protocol-panel';
import { UnitControlPanel } from '@/components/unit-control-panel';
import { ObjectPortrait } from '@/components/object-portrait';

const counts = numberFormat();
const coordinate = numberFormat({
  useGrouping: false,
  maximumFractionDigits: 0,
  signDisplay: 'negative',
});
const sampleTime = timeFormat({ timeStyle: 'medium', hour12: false });

type Unit = Snapshot['units'][number];
type Building = NonNullable<Snapshot['buildings']>[number];
type DetailTab = 'units' | 'buildings' | 'map';
const detailTabs = translatedLabels({
  units: 'common.unitsLabel',
  buildings: 'common.buildings',
  map: 'field.mapBuildings',
});
const playerDetailViews = ['units', 'buildings', 'map'] as const;
const factionNames = translatedLabels({
  allies: 'common.allies',
  soviet: 'common.soviets',
  japan: 'common.empireOfTheRisingSun',
}) satisfies Record<Faction, string>;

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
    <section className="field-data" aria-label={tr('common.fieldData')}>
      <div className="field-toolbar">
        <DetailTabs views={playerDetailViews} view={view} onChange={setView} />
        {view !== 'map' && (
          <select aria-label={tr('field.faction')} value={side} onChange={event => setSide(event.currentTarget.value)}>
            <option value="both">{tr('field.both')}</option>
            <option value="friendly">{tr('common.own')}</option>
            <option value="enemy">{tr('common.visibleEnemy')}</option>
            {allies.map(({ player }) => (
              <option key={player.id} value={'ally-' + player.id}>
                {tr('field.allies')} {player.id}
              </option>
            ))}
            {!ally && side.startsWith('ally-') && <option value={side}>{tr('field.alliedDataUnavailable')}</option>}
          </select>
        )}
        <input
          type="search"
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          aria-label={tr('field.searchByName')}
          placeholder={tr('field.searchByName')}
        />
      </div>
      <div id="detail-panel" role="tabpanel" aria-labelledby={'detail-tab-' + view} tabIndex={0} data-both={both}>
        {view === 'map' ? (
          <ObjectList
            title={tr('field.mapBuildings')}
            rows={snapshot.mapBuildings}
            total={snapshot.mapBuildingCount}
            search={search}
          >
            {(buildings, label) => <BuildingTable buildings={buildings} label={label} />}
          </ObjectList>
        ) : (
          <>
            {side !== 'enemy' &&
              (side.startsWith('ally-') && !ally ? (
                <p className="notice">{tr('field.alliedDataUnavailableLabel')}</p>
              ) : (
                <section key={owner.player.id} aria-label={tr('field.matchDetails')}>
                  <PlayerList
                    view={view}
                    search={search}
                    title={ally ? tr('field.allies') + ' ' + owner.player.id : tr('common.own')}
                    data={owner}
                    names={names}
                    localSnapshot={canOperate ? snapshot : undefined}
                    native={native}
                  />
                  <div className="field-facts">
                    {ally && (
                      <>
                        <span>
                          {tr('common.credits')} {owner.player.credits?.toLocaleString(locale()) ?? '—'}
                        </span>
                        <span>
                          {tr('common.power')}{' '}
                          {owner.player.power
                            ? owner.player.power.consumed + ' / ' + owner.player.power.generated
                            : '—'}
                        </span>
                      </>
                    )}
                    <span>
                      {tr('field.protocolPoints')} {owner.player.protocolPoints ?? '—'}
                    </span>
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
              <section className="field-enemies" aria-label={tr('field.enemyStatus')}>
                {enemies?.length ? (
                  enemies.map(enemy => (
                    <PlayerList
                      key={enemy.playerId}
                      view={view}
                      search={search}
                      title={
                        enemies.length === 1
                          ? tr('common.visibleEnemy')
                          : tr('common.visibleEnemy') + ' ' + enemy.playerId + ' · '
                      }
                      data={enemy}
                      names={names}
                    />
                  ))
                ) : (
                  <p className="notice">{enemies ? tr('field.noEnemyPlayers') : tr('field.enemyDataUnavailable')}</p>
                )}
              </section>
            )}
          </>
        )}
      </div>
      <div className="field-facts">
        <SnapshotTime snapshot={snapshot} />
        {status?.gameBuild && (
          <span>
            {tr('field.gameBuild')} {status.gameBuild}
          </span>
        )}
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
  const label = tr('field.objectTitle', { side: title, objects: detailTabs[view] });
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
    : playerNames.filter(unit => unit.present && !unit.detailed && unitDisplay(unit).toLowerCase().includes(search));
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
        unitName={unit => {
          const named = byId.get(unitObservationId(unit) ?? '');
          return named ? callsign(named.name) : undefined;
        }}
      >
        {(group, name) => (
          <UnitTable label={name} units={group} names={byId} native={native} localSnapshot={localSnapshot} />
        )}
      </ObjectList>
      {extra.length > 0 && (
        <details className="roster-extra">
          <summary>
            {tr('field.other')} {counts.format(extra.length)} {tr('field.identifiedUnits')}
          </summary>
          <ul>
            {extra.map(unit => (
              <li key={unit.id}>{unitDisplay(unit)}</li>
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
      gameName(row.name, row.typeId).toLowerCase().includes(search) ||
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
        <p className="notice">{tr('field.dataUnavailable')}</p>
      ) : matches.length === 0 ? (
        <p className="notice">
          {search ? tr('field.noMatches') : count ? tr('field.noCoordinatesAvailable') : tr('field.empty', { title })}
        </p>
      ) : (
        <>
          <div className="field-labels" aria-hidden="true">
            <span>{tr('field.name')}</span>
            <span>{tr('field.damaged')}</span>
            <span>{tr('field.total')}</span>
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
                      <span className="unit-group-name">{gameName(name, group[0].typeId)}</span>
                      <span
                        className="number"
                        data-damaged={damaged > 0}
                        title={missing ? tr('field.someHealthValuesUnknown') : tr('field.damaged')}
                      >
                        <span className="sr-only">{tr('field.damaged')}</span>
                        {missing ? (damaged ? damaged + '+' : '—') : damaged}
                      </span>
                      <span className="unit-group-count number">
                        <span className="sr-only">{tr('field.total')}</span>
                        {counts.format(group.length)}
                      </span>
                    </summary>
                    <div className="unit-group-details">
                      {children(group, gameName(name, group[0].typeId) + ' ' + tr('field.details'))}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
          {count !== undefined && count > matches.length && (
            <p className="unit-limit">{tr('field.countVisible', { visible: matches.length, count })}</p>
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
    <div className="detail-tabs" role="tablist" aria-label={tr('field.dataCategory')} onKeyDown={navigateTabs}>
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
      {snapshot.freshness === 'stale' ? tr('field.snapshotExpired') + ' ' : tr('field.updated') + ' '}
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
          {showNames && <TableHead scope="col">{tr('field.callsign')}</TableHead>}
          <TableHead scope="col">{tr('field.health')}</TableHead>
          <TableHead scope="col" className="object-detail">
            {tr('field.mode')}
          </TableHead>
          <TableHead scope="col">{tr('field.position')}</TableHead>
          {localSnapshot && <TableHead scope="col">{tr('field.actions')}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {units.map((unit, index) => {
          const id = instanceId(unit);
          const observationId = unitObservationId(unit);
          const named = observationId ? names.get(observationId) : undefined;
          const displayName = named ? unitDisplay(named) : gameName(unit.name, unit.typeId);
          const isExpanded = id === expanded;
          const triggerId = id === undefined ? undefined : `unit-trigger-${id}`;
          const panelId = `unit-panel-${id}`;
          return (
            <Fragment key={observationId ?? id ?? index}>
              <TableRow data-expanded={isExpanded || undefined}>
                {showNames && <TableCell className="unit-name">{named ? callsign(named.name) : '—'}</TableCell>}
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
                      aria-label={tr('field.controlAt', { displayName, position: formatPosition(unit.position) })}
                      aria-expanded={isExpanded}
                      aria-controls={isExpanded ? panelId : undefined}
                      title={containmentLabel(unit) ?? (id === undefined ? tr('field.unitUnavailable') : undefined)}
                      onClick={() => setExpanded(isExpanded ? null : (id ?? null))}
                    >
                      {isExpanded ? tr('field.collapse') : tr('field.actions')}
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
          <TableHead scope="col">{tr('field.name')}</TableHead>
          <TableHead scope="col">{tr('field.health')}</TableHead>
          {showProduction && (
            <TableHead scope="col" className="object-detail">
              {tr('common.productionQueue')}
            </TableHead>
          )}
          <TableHead scope="col">{tr('field.position')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {buildings.map(building => {
          const key = buildingKey(building);
          const canExpand =
            !!localSnapshot &&
            (building.production !== null || !!building.trainable?.length || !!building.nativeControl);
          const isExpanded = canExpand && expanded === key;
          const name = gameName(building.name === '?' ? building.typeId : building.name, building.typeId);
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
                      aria-label={tr('field.at', { name, position: formatPosition(building.position) })}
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
        <span data-low-health={health.current / health.max <= lowHealthRatio}>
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
  return unit.containment === 'garrisoned'
    ? tr('field.garrisoned')
    : unit.containment
      ? tr('field.transported')
      : undefined;
}

function UnitMode({ unit }: { unit: Unit }) {
  const containment = containmentLabel(unit);
  if (containment) return <span className="unit-containment">{containment}</span>;
  const state = unit.submerged ? tr('field.submerged') : unit.airborne ? tr('field.airborne') : undefined;
  const mode = unit.weaponMode && gameName(unit.weaponMode);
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
        <span className="unit-pose">
          {tr('field.heading')} {coordinate.format((facing * 180) / Math.PI)}°
        </span>
      )}
    </TableCell>
  );
}

function ProductionQueue({ items, summaryOnly = false }: { items: Building['production']; summaryOnly?: boolean }) {
  if (!items) return '—';
  if (items.length === 0) return tr('field.idle');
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
  const name = gameName(item.name ?? item.typeId, item.typeId);
  const progress = item.progress == null ? name : `${name} · ${Math.round(item.progress)}%`;
  return (
    <span className="queue-item">
      <ObjectPortrait typeId={item.typeId} />
      <span>{item.state === 'paused' ? tr('field.paused', { progress }) : progress}</span>
    </span>
  );
}

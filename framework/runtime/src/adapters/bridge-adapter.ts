import type {
  Feed,
  MatchMap,
  NativeUnitFailure,
  HudOrderReason,
  ProductionReason,
  Snapshot,
  UnitOrderReason,
} from '../feed';
import type { BridgeClient } from '../bridge-client';
import { isConstructionYard, openingKind, readConstruction } from './construction-adapter';
import {
  controllableUnit,
  type EvacuationGroup,
  type Frame,
  type Intent,
  type ObservedBuilding,
  type ObservedUnit,
  type Producer,
  type ProductionView,
  type Soldier,
  type Submission,
  type VisibleEnemy,
} from '../core/contracts';
import { gameObject, PRODUCTS, UNIT_KINDS, VEHICLES } from '../../../sdk/src/catalog';
import { canAfford, clearanceCost, trainingCost } from '../../../sdk/src/economy';
import { demoProtocolReady } from '../../../sdk/src/protocols';
import { protocolAllowed } from '../core/protocols';
import { checkAttack } from '../core/attack';
import { nativeId } from '../../../sdk/src/deployment';
import { sameDeployment } from '../core/deployment';
import { sameEvacuation } from '../core/evacuation';
import { currentQueueTarget } from '../core/production-queue';
import { productionReason } from '../../../sdk/src/technology';
import { abilityReason, maintenanceReason } from '../../../sdk/src/capabilities';
import type { Actor, BuildingControl, Aircraft, TrainableKind, Vehicle, WeaponState } from '../../../sdk/src';

const MAX_SAMPLE_AGE_MS = 2500;

function readNavigationGrid(grid: Snapshot['navigationGrid']): Snapshot['navigationGrid'] {
  if (
    !grid ||
    !Number.isFinite(grid.originX) ||
    !Number.isFinite(grid.originY) ||
    !Array.isArray(grid.rows) ||
    !grid.rows.length ||
    grid.rows.length > 128
  )
    return;
  if (
    grid.rows.every(row => typeof row === 'string' && /^[.#]{1,128}$/.test(row) && row.length === grid.rows[0].length)
  )
    return grid;
}

// Native detail rows are capped. Keep identity-only records separate from actionable actors.
function overflowIdentities({ units, unitCount, unitRoster }: Snapshot) {
  if (units.length >= unitCount || unitRoster?.length !== unitCount) return;
  const ids = new Map<string, string>();
  for (const { observationId: id, typeId } of unitRoster) {
    if (!nativeId(id) || ids.has(id) || !typeId) return;
    ids.set(id, typeId);
  }
  const detailed = new Set<string>();
  for (const unit of units) {
    const id = unit.observationId ?? unit.nativeId?.toString();
    if (
      !id ||
      detailed.has(id) ||
      ids.get(id) !== unit.typeId ||
      (unit.nativeId !== undefined && String(unit.nativeId) !== id)
    )
      return;
    detailed.add(id);
  }
  return Array.from(ids, ([id, typeId]) => ({ id, typeId }));
}

function readRoster(snapshot: Snapshot, native: boolean) {
  function friendly({
    player,
    unitCount,
    units,
    buildingCount,
    buildings,
  }: Pick<Snapshot, 'player' | 'unitCount' | 'units' | 'buildingCount' | 'buildings'>) {
    return {
      id: player.id,
      unitCount,
      buildingCount,
      unitsComplete: units.length === unitCount,
      buildingsComplete: buildingCount === undefined ? undefined : buildings?.length === buildingCount,
    };
  }
  return {
    self: {
      ...friendly(snapshot),
      ...(native && snapshot.units.length < snapshot.unitCount && { unitIdentities: overflowIdentities(snapshot) }),
    },
    allies: snapshot.allies?.map(friendly) ?? null,
    // Never expose counts or completeness inferred from hidden enemy objects.
    enemies: snapshot.enemies?.map(enemy => ({ id: enemy.playerId })) ?? null,
    neutralBuildingCount: snapshot.mapBuildingCount,
    neutralBuildingsComplete:
      snapshot.mapBuildingCount === undefined ? undefined : snapshot.mapBuildings?.length === snapshot.mapBuildingCount,
  };
}

// A visible object can have a weapon without any local command handle.
function weaponState({
  weaponMode,
  veterancy,
  shrunk,
  noAttack,
}: Snapshot['units'][number] | NonNullable<Snapshot['buildings']>[number]): WeaponState {
  return {
    ...(weaponMode && { weaponMode }),
    ...(veterancy !== undefined && { veterancy }),
    ...(shrunk !== undefined && { shrunk }),
    ...(noAttack !== undefined && { noAttack }),
  };
}

function observeUnits(
  snapshot: Snapshot,
  handles: ReadonlyMap<Snapshot['units'][number], string>,
  demo: boolean,
): {
  observedUnits: ObservedUnit[];
  visibleEnemies: VisibleEnemy[];
} {
  const observedUnits: ObservedUnit[] = [];
  const visibleEnemies: VisibleEnemy[] = [];
  function add(units: Snapshot['units'], playerId: number, ownership: ObservedUnit['ownership']) {
    for (const unit of units) {
      if (ownership === 'enemy' && (unit.localVisibility !== 'visible' || unit.containment)) continue;
      const targetable =
        !!unit.targetId &&
        String(unit.targetId) === unit.observationId &&
        !unit.containment &&
        (unit.nativeId === undefined || unit.nativeId === unit.targetId);
      const airborne =
        unit.targetKind === 'aircraft' ||
        unit.typeId === '0x12E7D7A4' ||
        ['战机形态', '直升机形态', '天翼形态'].includes(unit.weaponMode ?? '');
      const observation = {
        ...weaponState(unit),
        ...(unit.containment && { containment: unit.containment }),
        id: unit.observationId ?? unit.nativeId?.toString() ?? unit.control?.instanceId,
        playerId,
        typeId: unit.typeId,
        faction: unit.faction,
        position: unit.position,
        health: unit.health ?? undefined,
        ...(unit.targetKind && { targetKind: unit.targetKind }),
        ...(airborne && { airborne: true }),
        ...(ownership === 'local' && unit.weaponMode === '部署中' && { deploying: true }),
        ...(!demo && { targetable }),
      };
      const controlId = ownership === 'local' ? handles.get(unit) : undefined;
      // The demo assigns trained-N only after a job completes (bridge/demo/production.rs).
      const produced = demo && controlId && /^trained-\d+$/.test(controlId) ? true : undefined;
      observedUnits.push({ ...observation, ownership, contained: !!unit.containment, controlId, produced });
      if (ownership === 'enemy') visibleEnemies.push(observation);
    }
  }
  add(snapshot.units, snapshot.player.id, 'local');
  for (const ally of snapshot.allies ?? []) add(ally.units, ally.player.id, 'ally');
  for (const enemy of snapshot.enemies ?? []) add(enemy.units, enemy.playerId, 'enemy');
  return { observedUnits, visibleEnemies };
}

function readEvacuations(snapshot: Snapshot): EvacuationGroup[] | undefined {
  const { units, unitCount } = snapshot;
  // Missing or ambiguous passengers could hide a manual takeover in the same container.
  if (units.length !== unitCount || !units.some(unit => unit.unloadContainerId !== undefined)) return;
  const ids = new Set<number>();
  const validId = (id: number | undefined): id is number =>
    id !== undefined && Number.isSafeInteger(id) && id > 0 && id < 0xffffffff;
  const groups = new Map<
    string,
    { containment: EvacuationGroup['containment']; passengers: { id: string; typeId: string }[] }
  >();
  for (const unit of units) {
    const { nativeId, unloadContainerId, containment, typeId } = unit;
    if (!validId(nativeId) || ids.has(nativeId) || (unit.observationId ?? String(nativeId)) !== String(nativeId))
      return;
    ids.add(nativeId);
    if (unloadContainerId === undefined) continue;
    if (
      !validId(unloadContainerId) ||
      nativeId === unloadContainerId ||
      (containment !== 'transported' && containment !== 'garrisoned') ||
      !typeId ||
      !(unit.health && unit.health.current > 0 && Number.isFinite(unit.health.current))
    )
      return;
    const containerId = String(unloadContainerId);
    let group = groups.get(containerId);
    if (!group) {
      group = { containment, passengers: [] };
      groups.set(containerId, group);
    }
    if (group.containment !== containment) return;
    group.passengers.push({ id: String(nativeId), typeId });
  }
  return [...groups].map(([containerId, group]) => ({ containerId, ...group }));
}

function observeBuildings(snapshot: Snapshot): ObservedBuilding[] {
  const buildings: ObservedBuilding[] = [];
  function add(items: Snapshot['buildings'], ownership: ObservedBuilding['ownership'], playerId?: number) {
    for (const building of items ?? []) {
      if (ownership === 'enemy' && building.localVisibility !== 'visible') continue;
      buildings.push({
        ...weaponState(building),
        id: building.instanceId,
        ownership,
        playerId,
        typeId: building.typeId,
        position: building.position,
        health: building.health ?? undefined,
        constructionYard: isConstructionYard(building.typeId),
        ...(ownership === 'local' && {
          ...(building.trainable && {
            productionOptions: building.trainable.map(option => {
              const disabledReason = productionReason(option);
              return disabledReason ? { ...option, disabledReason } : option;
            }),
          }),
          productionQueue:
            building.production?.map(({ id, typeId, name, progress, state }) => ({
              ...(id !== undefined && { id }),
              typeId,
              name,
              progress,
              ...(state !== undefined && { state }),
              kind: PRODUCTS.get(typeId) ?? openingKind(typeId),
            })) ?? null,
        }),
      });
    }
  }
  add(snapshot.buildings, 'local', snapshot.player.id);
  add(snapshot.mapBuildings, 'neutral');
  for (const ally of snapshot.allies ?? []) add(ally.buildings, 'ally', ally.player.id);
  for (const enemy of snapshot.enemies ?? []) add(enemy.buildings, 'enemy', enemy.playerId);
  return buildings;
}

function readProduction(snapshot: Snapshot): ProductionView {
  const infantry = { peacekeeper: 0, javelin: 0 };
  for (const unit of snapshot.units) {
    const kind = UNIT_KINDS.get(unit.typeId);
    if (kind && kind !== 'attack_dog' && (unit.health?.current ?? 1) > 0) ++infantry[kind];
  }

  const producers = new Map<string, Producer>();
  let remainingQueueCost = 0;
  let complete =
    snapshot.units.length === snapshot.unitCount &&
    !!snapshot.buildings &&
    (snapshot.buildingCount ?? snapshot.buildings.length) === snapshot.buildings.length;
  for (const building of snapshot.buildings ?? []) {
    // Upgrade queue entries don't expose their remaining charge. Reserve the full
    // amount until the yard finishes or cancels the upgrade.
    if (building.nativeControl?.clearance === 'researching') remainingQueueCost += clearanceCost;
    const types = new Map((building.trainable ?? []).map(option => [option.typeId, option]));
    for (const item of building.production ?? []) {
      const cost = types.get(item.typeId)?.cost;
      if (item.state === 'ready_to_place') continue;
      if (cost === undefined || !Number.isSafeInteger(cost) || cost < 0) complete = false;
      else remainingQueueCost += Math.ceil((cost * (100 - Math.min(100, Math.max(0, item.progress ?? 0)))) / 100);
    }
    const queue = building.production?.map(item => PRODUCTS.get(item.typeId) ?? null) ?? null;
    if (types.size && queue === null) complete = false;
    if (!building.instanceId) {
      if (queue?.some(kind => kind !== null)) complete = false;
      continue;
    }
    const options = new Map<TrainableKind, number>();
    const disabled = new Map<TrainableKind, string>();
    for (const option of types.values()) {
      const kind = PRODUCTS.get(option.typeId);
      if (!kind || option.structure) continue;
      const reason = productionReason(option);
      if (reason) disabled.set(kind, reason);
      else if (!options.has(kind)) options.set(kind, option.cost);
    }
    for (const kind of options.keys()) disabled.delete(kind);
    if (options.size || disabled.size || queue?.some(kind => kind !== null)) {
      producers.set(building.instanceId, { id: building.instanceId, options, queue, disabled });
    }
  }
  return {
    credits: snapshot.player.credits,
    remainingQueueCost,
    complete,
    infantry,
    producers,
  };
}

export function readFrame(feed: Feed, now: number, nativeAvailable: boolean, map?: MatchMap): Frame {
  if (feed.connection !== 'connected') return { matchId: null, world: null, reason: 'disconnected' };
  const { status, snapshot } = feed;
  const matchId = status.matchId;
  // Native post-match results are reported as loading, often without a menu sample.
  // This is a session boundary only. It says nothing about victory or defeat.
  if (status.gamePhase === 'menu' || status.gamePhase === 'loading') {
    return { matchId: null, world: null, reason: 'not_in_match' };
  }
  if (status.gamePhase !== 'in_match' || !matchId) {
    return {
      matchId: null,
      world: null,
      reason: 'not_in_match',
      interruption: status.gamePhase === 'in_match' ? 'missing_match_id' : status.gamePhase,
    };
  }
  if (!snapshot || snapshot.matchId !== matchId) return { matchId, world: null, reason: 'waiting_for_snapshot' };
  const capturedAt = Date.parse(snapshot.capturedAt);
  if (snapshot.freshness === 'stale' || !Number.isFinite(capturedAt) || now - capturedAt >= MAX_SAMPLE_AGE_MS) {
    return { matchId, world: null, reason: 'stale' };
  }

  const demo = status.source === 'demo';
  const canUseNative = !demo && nativeAvailable && status.buildSupport === 'supported';
  const soldiers = new Map<string, Soldier>();
  const actors = new Map<string, Omit<Actor, 'available'>>();
  const maintenance = new Map<string, Omit<BuildingControl, 'available'>>();
  const vehicles = new Map<string, Omit<Vehicle, 'available'>>();
  const aircraft = new Map<string, Omit<Aircraft, 'available'>>();
  const deployment = new Map<string, Snapshot['units'][number]['position']>();
  const dedicatedScouts = new Map<string, Soldier>();
  const handles = new Map<Snapshot['units'][number], string>();
  let directAttack = demo,
    directBuildingAttack = false;
  let infantryRoster = snapshot.units.length === snapshot.unitCount ? new Set<string>() : undefined;
  for (const unit of snapshot.units) {
    const definition = gameObject(unit.typeId);
    const weapon = weaponState(unit);
    const attackEnabled = unit.nativeControl?.directAttack === true && !unit.noAttack;
    if (
      canUseNative &&
      definition?.category === 'unit' &&
      unit.nativeId &&
      !unit.containment &&
      unit.nativeControl &&
      unit.health &&
      Number.isFinite(unit.health.current) &&
      unit.health.current > 0 &&
      !(definition.kind === 'ifv' && unit.weaponMode !== '导弹')
    ) {
      const id = String(unit.nativeId);
      const control = unit.nativeControl;
      const canAttack =
        attackEnabled &&
        !!definition.attack &&
        (definition.control !== 'vehicle' || snapshot.player.faction === 'allies');
      directAttack ||= canAttack;
      const deploying = unit.weaponMode === '部署中';
      const abilities = (control.abilities ?? []).filter(
        a =>
          (a.id !== 'deploy' || (!deploying && snapshot.player.faction === definition.faction)) &&
          definition.abilities?.some(d => d.id === a.id && d.target === a.target),
      );
      actors.set(id, {
        ...weapon,
        id,
        typeId: unit.typeId,
        position: unit.position,
        health: unit.health,
        stance: control.stance,
        alternateMode: control.mode?.alternate,
        directAttack: canAttack,
        abilities,
        ...(deploying && { deploying }),
      });
      handles.set(unit, id);
    }
    const vehicle = VEHICLES.get(unit.typeId);
    if (
      vehicle &&
      canUseNative &&
      snapshot.player.faction === 'allies' &&
      unit.nativeId &&
      !unit.containment &&
      unit.nativeControl &&
      unit.health &&
      unit.health.current > 0 &&
      (vehicle !== 'ifv' || unit.weaponMode === '导弹')
    ) {
      const id = String(unit.nativeId);
      vehicles.set(id, {
        ...weapon,
        id,
        kind: vehicle,
        position: unit.position,
        health: unit.health,
        stance: unit.nativeControl.stance,
        directAttack: attackEnabled,
        alternateMode: vehicle === 'guardian' ? unit.nativeControl.mode?.alternate : undefined,
      });
      handles.set(unit, id);
      directAttack ||= attackEnabled;
      directBuildingAttack ||= attackEnabled;
      continue;
    }
    if (
      canUseNative &&
      definition?.deploysYard &&
      unit.nativeId &&
      actors
        .get(String(unit.nativeId))
        ?.abilities.some(ability => ability.id === 'deploy' && ability.target === 'position')
    ) {
      deployment.set(String(unit.nativeId), unit.position);
    }
    if (
      canUseNative &&
      unit.nativeId &&
      !unit.containment &&
      unit.nativeControl &&
      unit.health &&
      unit.health.current > 0 &&
      PRODUCTS.get(unit.typeId) === 'vindicator'
    ) {
      const id = String(unit.nativeId);
      const canReturn = !!unit.nativeControl.abilities?.some(a => a.id === 'return' && a.target === 'none');
      aircraft.set(id, {
        ...weapon,
        id,
        kind: 'vindicator',
        position: unit.position,
        health: unit.health,
        directAttack: attackEnabled,
        canReturn,
      });
      handles.set(unit, id);
      directAttack ||= attackEnabled;
      directBuildingAttack ||= attackEnabled;
      continue;
    }
    const kind = UNIT_KINDS.get(unit.typeId);
    if (!kind) continue;
    const infantry = kind !== 'attack_dog';
    const id = demo ? unit.control?.instanceId : unit.nativeId?.toString();
    if (infantry) {
      if (id) infantryRoster?.add(id);
      else infantryRoster = undefined;
    }
    const control = demo ? unit.control : unit.nativeControl;
    if (id && control && !unit.containment) {
      handles.set(unit, id);
      const canAttack = canUseNative && attackEnabled && (unit.health?.current ?? 0) > 0;
      directAttack ||= canAttack;
      directBuildingAttack ||= canAttack && infantry;
      (infantry ? soldiers : dedicatedScouts).set(id, {
        ...weapon,
        id,
        kind,
        name: unit.name,
        position: unit.position,
        health: unit.health ?? undefined,
        stance: control.stance,
        alternateMode: canUseNative ? unit.nativeControl?.mode?.alternate : undefined,
        ...(!demo && { directAttack: canAttack }),
      });
    }
  }
  if (canUseNative)
    for (const b of snapshot.buildings ?? []) {
      if (
        b.instanceId &&
        b.nativeControl &&
        b.health &&
        b.health.current > 0 &&
        (b.nativeControl.canSell || typeof b.nativeControl.repairing === 'boolean')
      ) {
        maintenance.set(b.instanceId, {
          id: b.instanceId,
          typeId: b.typeId,
          canSell: b.nativeControl.canSell,
          repairing: b.nativeControl.repairing,
        });
      }
    }
  const { observedUnits, visibleEnemies } = observeUnits(snapshot, handles, demo);
  const production = readProduction(snapshot);
  const construction =
    status.source === 'native' && status.buildSupport === 'supported' ? readConstruction(snapshot) : undefined;
  return {
    matchId,
    world: {
      matchId,
      sequence: snapshot.sequence,
      capturedAt,
      source: status.source,
      roster: readRoster(snapshot, status.source === 'native'),
      evacuations: canUseNative ? readEvacuations(snapshot) : undefined,
      soldiers,
      actors: actors.size ? actors : undefined,
      maintenance: maintenance.size ? maintenance : undefined,
      vehicles: vehicles.size ? vehicles : undefined,
      dedicatedScouts,
      infantryRoster,
      aircraft: aircraft.size ? aircraft : undefined,
      deployment: deployment.size ? deployment : undefined,
      terrain: map?.matchId === matchId ? map.terrain : undefined,
      observedUnits,
      visibleEnemies,
      buildings: observeBuildings(snapshot),
      navigationGrid: readNavigationGrid(snapshot.navigationGrid),
      power: snapshot.player.power ?? undefined,
      protocols: snapshot.player.protocols,
      activatableProtocols:
        demo && status.buildSupport === 'supported'
          ? snapshot.player.protocols?.filter(p => demoProtocolReady(snapshot.player.protocols, p.id)).map(p => p.id)
          : undefined,
      selectableProtocols:
        canUseNative && snapshot.player.faction === 'allies' ? snapshot.player.selectableProtocols : undefined,
      protocolPoints: snapshot.player.protocolPoints ?? undefined,
      production,
      construction,
    },
    canControl:
      demo ||
      (canUseNative &&
        (soldiers.size > 0 || dedicatedScouts.size > 0 || aircraft.size > 0 || vehicles.size > 0 || actors.size > 0)),
    canTrain: (demo || canUseNative) && [...production.producers.values()].some(producer => producer.options.size > 0),
    canBuild: canUseNative && !!construction?.yards.size,
    directAttack,
    directBuildingAttack,
  };
}

export async function sendIntent(
  client: Pick<BridgeClient, 'feed' | 'orderUnit' | 'orderNativeUnit' | 'orderProduction'> &
    Partial<Pick<BridgeClient, 'orderHud' | 'matchMap'>>,
  intent: Intent,
  now: number,
  nativeAvailable: boolean,
): Promise<Submission> {
  const { feed } = client;
  if (feed.connection !== 'connected') return { kind: 'busy', reason: 'disconnected' };
  const frame = readFrame(feed, now, nativeAvailable, client.matchMap);
  if (frame.matchId !== intent.matchId) return { kind: 'busy', reason: 'match_changed' };
  if (!frame.world || frame.world.sequence !== intent.sequence) {
    return { kind: 'busy', reason: !frame.world && frame.reason === 'stale' ? 'snapshot_stale' : 'snapshot_changed' };
  }
  if ('protocolId' in intent) {
    if (!client.orderHud || !protocolAllowed(frame.world, intent.action.type, intent.protocolId))
      return { kind: 'unavailable', reason: 'protocol_unavailable' };
    const result = await client.orderHud({
      matchId: intent.matchId,
      action: { type: intent.action.type, protocolId: intent.protocolId },
    });
    if (
      result.ok &&
      intent.action.type === 'activate_protocol' &&
      (!Number.isSafeInteger(result.receipt.sequence) || result.receipt.sequence <= intent.sequence)
    )
      return { kind: 'unknown', reason: 'command_unconfirmed' };
    return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
  }
  if ('buildingId' in intent) {
    const { action, buildingId, matchId } = intent;
    const building = feed.snapshot?.buildings?.find(building => building.instanceId === buildingId);
    if ('itemId' in action) {
      if (frame.world.source !== 'demo' || feed.status.buildSupport !== 'supported' || !frame.canTrain)
        return { kind: 'unavailable', reason: 'production_unavailable' };
      if (!currentQueueTarget(frame.world, buildingId, action)) return { kind: 'busy', reason: 'queue_changed' };
      const { type, itemId } = action;
      const result = await client.orderProduction({ matchId, buildingId, action: { type, itemId } });
      if (!result.ok) return failure(result.reason);
      const { sequence } = result.receipt;
      if (!Number.isSafeInteger(sequence) || sequence <= intent.sequence)
        return { kind: 'unknown', reason: 'command_unconfirmed' };
      return { kind: 'submitted', sequence };
    }
    if (action.type === 'sell' || action.type === 'repair') {
      if (
        frame.world.source !== 'native' ||
        !nativeAvailable ||
        maintenanceReason(frame.world.maintenance?.get(buildingId), action)
      )
        return { kind: 'unavailable', reason: 'maintenance_unavailable' };
      const result = await client.orderProduction({ matchId, buildingId, action });
      return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
    }
    if (action.type === 'upgrade_clearance') {
      const yard = frame.world.construction?.yards.get(buildingId);
      const production = frame.world.production;
      if (
        !frame.canBuild ||
        frame.world.source !== 'native' ||
        yard?.clearance !== 'available' ||
        yard.queue.length ||
        !production ||
        !canAfford(production, clearanceCost)
      )
        return { kind: 'busy', reason: 'queue_changed' };
      const result = await client.orderProduction({ matchId, buildingId, action });
      return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
    }
    const type = building?.trainable?.find(
      option =>
        (action.type === 'place' || !productionReason(option)) &&
        (action.type === 'train'
          ? !option.structure && PRODUCTS.get(option.typeId) === action.kind
          : option.structure && openingKind(option.typeId) === action.kind),
    );
    if (!type) {
      return { kind: 'rejected', reason: 'production_unavailable', notSent: true };
    }
    const production = frame.world.production;
    if (action.type === 'train') {
      if (!frame.canTrain) return { kind: 'unavailable', reason: 'production_unavailable' };
      const cost = trainingCost(type.cost, action.count);
      if (cost === undefined) return { kind: 'rejected', reason: 'production_unavailable', notSent: true };
      const producer = production?.producers.get(buildingId);
      if (
        !production ||
        producer?.queue?.length !== 0 ||
        producer.options.get(action.kind) !== type.cost ||
        !canAfford(production, cost, 'reserveCredits' in intent ? intent.reserveCredits : 0)
      )
        return { kind: 'busy', reason: 'queue_changed' };
    } else {
      if (action.type === 'build' && (!production || !canAfford(production, type.cost)))
        return { kind: 'busy', reason: 'queue_changed' };
      if (!frame.canBuild || !frame.world.construction?.complete)
        return { kind: 'unavailable', reason: 'production_unavailable' };
      const yard = frame.world.construction?.yards.get(buildingId);
      if (
        !yard ||
        (action.type === 'build'
          ? yard.queue.length !== 0
          : !yard.queue.some(item => item.kind === action.kind && item.ready))
      )
        return { kind: 'busy', reason: 'queue_changed' };
    }
    const result = await client.orderProduction({
      matchId,
      buildingId,
      action:
        action.type === 'place'
          ? { type: action.type, typeId: type.typeId, position: action.position }
          : { type: action.type === 'train' && action.count === 5 ? 'train_five' : action.type, typeId: type.typeId },
    });
    return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
  }
  const { action, matchId, unitId } = intent;
  if (action.type === 'evacuate') {
    if (!client.orderHud || !sameEvacuation(frame.world, unitId, action))
      return { kind: 'unavailable', reason: 'evacuation_unavailable' };
    const result = await client.orderHud({ matchId, action: { type: 'evacuate', unitId } });
    return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
  }
  if (action.type === 'use_ability') {
    const reason = abilityReason(
      frame.world.actors?.get(unitId),
      action,
      frame.world.visibleEnemies,
      frame.world.roster,
      frame.world.observedUnits,
    );
    if (!frame.canControl || frame.world.source !== 'native' || reason)
      return { kind: 'unavailable', reason: reason ?? 'ability_unavailable' };
    const { target, abilityId } = action;
    const result = await client.orderNativeUnit(
      {
        matchId,
        unitId: Number(unitId),
        action: {
          type: 'use_ability',
          abilityId,
          target:
            target.type === 'unit'
              ? { type: 'unit', targetId: Number(target.targetId) }
              : target.type === 'position'
                ? { type: 'position', x: target.x, y: target.y, z: target.z }
                : { type: 'none' },
        },
      },
      new AbortController().signal,
    );
    return result.ok ? { kind: 'submitted' } : failure(result.reason);
  }
  if (action.type === 'deploy' || action.type === 'deploy_core') {
    if (!frame.canControl || !sameDeployment(frame.world, unitId, action))
      return { kind: 'unavailable', reason: 'deployment_unavailable' };
    const { x, y, z } = action.position;
    const result = await client.orderNativeUnit(
      {
        matchId,
        unitId: Number(unitId),
        action: { type: 'use_ability', abilityId: 'deploy', target: { type: 'position', x, y, z } },
      },
      new AbortController().signal,
    );
    return result.ok ? { kind: 'submitted' } : failure(result.reason);
  }
  if (action.type === 'return_to_base') {
    if (frame.world.source !== 'native' || !frame.world.aircraft?.get(unitId)?.canReturn)
      return { kind: 'unavailable', reason: 'return_unavailable' };
    const result = await client.orderNativeUnit(
      {
        matchId,
        unitId: Number(unitId),
        action: { type: 'use_ability', abilityId: 'return', target: { type: 'none' } },
      },
      new AbortController().signal,
    );
    return result.ok ? { kind: 'submitted' } : failure(result.reason);
  }
  if (!frame.canControl) return { kind: 'unavailable', reason: 'command_unavailable' };
  if (action.type === 'attack') {
    const reason = checkAttack(frame, unitId, action);
    if (reason === 'direct_attack_unsupported') return { kind: 'unavailable', reason: 'command_unavailable' };
    if (reason) return { kind: 'busy', reason };
    const { playerId, targetId, targetType = 'unit' } = action;
    if (frame.world.source === 'native') {
      const result = await client.orderNativeUnit(
        {
          matchId,
          unitId: Number(unitId),
          action: { type: 'attack', playerId, targetId: Number(targetId), targetType },
        },
        new AbortController().signal,
      );
      return result.ok ? { kind: 'submitted' } : failure(result.reason);
    }
    const result = await client.orderUnit({ matchId, unitId, action: { type: 'attack', playerId, targetId } });
    return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
  }
  const unit = controllableUnit(frame.world, intent.unitId);
  if (!unit || (unit.health?.current ?? 1) <= 0) return { kind: 'busy', reason: 'unit_unavailable' };
  if (action.type === 'set_mode') {
    if (frame.world.source !== 'native' || typeof unit.alternateMode !== 'boolean') {
      return { kind: 'unavailable', reason: 'mode_unavailable' };
    }
    if (action.alternate === unit.alternateMode) return { kind: 'busy', reason: 'snapshot_changed' };
    const result = await client.orderNativeUnit(
      { matchId, unitId: Number(unitId), action },
      new AbortController().signal,
    );
    return result.ok ? { kind: 'submitted' } : failure(result.reason);
  }
  const stance = { type: 'set_stance', stance: action.type === 'set_stance' ? action.stance : 'hold_ground' } as const;
  if (feed.status.source === 'demo') {
    const result = await client.orderUnit({ matchId, unitId, action: action.type === 'move' ? action : stance });
    return result.ok ? { kind: 'submitted', sequence: result.receipt.sequence } : failure(result.reason);
  }
  const id = Number(unitId);
  const request =
    action.type === 'move'
      ? {
          matchId,
          unitMove: action.target ? { unitId: id, target: action.target } : { unitId: id, direction: action.direction },
        }
      : { matchId, unitId: id, action: stance };
  const result = await client.orderNativeUnit(request, new AbortController().signal);
  return result.ok ? { kind: 'submitted' } : failure(result.reason);
}

function failure(reason: NativeUnitFailure | UnitOrderReason | ProductionReason | HudOrderReason): Submission {
  switch (reason) {
    case 'input_busy':
    case 'queue_changed':
    case 'queue_full':
    case 'snapshot_unavailable':
    case 'match_changed':
      return { kind: 'busy', reason };
    case 'control_lost':
    case 'command_unsupported_match':
    case 'unsupported_source':
      return { kind: 'unavailable', reason };
    case 'request_failed':
    case 'command_unconfirmed':
      return { kind: 'unknown', reason };
    default:
      return { kind: 'rejected', reason };
  }
}

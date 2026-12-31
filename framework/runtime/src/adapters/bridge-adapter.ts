import { validDestination, validFormation, validRoute } from '../../../sdk/src/unit-actions';
import { checkGroup } from '../core/group';
import {
  MAX_SAMPLE_AGE_MS,
  type Feed,
  type MatchMap,
  type OrderReason,
  type OrderResult,
  type Snapshot,
  type UnitOrder,
  type BuildingOrder,
} from '../feed';
import type { BridgeClient } from '../bridge-client';
import { isConstructionYard, readConstruction } from './construction-adapter';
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
import { catalog, gameObject } from '../../../sdk/src/catalog';
import { canAfford, clearanceCost, trainingCost } from '../../../sdk/src/economy';
import { demoProtocolReady } from '../../../sdk/src/protocols';
import { protocolAllowed } from '../core/protocols';
import { checkAttack } from '../core/attack';
import { nativeId } from '../../../sdk/src/deployment';
import { sameDeployment } from '../core/deployment';
import { sameEvacuation } from '../core/evacuation';
import { currentQueueTarget } from '../core/production-queue';
import { productionReason } from '../../../sdk/src/technology';
import { abilityReason, maintenanceReason, observedAirborne } from '../../../sdk/src/capabilities';
import type {
  Actor,
  BuildingControl,
  Aircraft,
  TrainableKind,
  UnitState,
  Vehicle,
  WeaponState,
} from '../../../sdk/src';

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

function unitState(unit: Snapshot['units'][number]): UnitState {
  const state = { ...weaponState(unit), ...(unit.faction && { faction: unit.faction }) };
  if (unit.containment) return state;
  const airborne = observedAirborne(unit);
  return {
    ...state,
    ...(Number.isFinite(unit.facing) && { facing: unit.facing }),
    ...(unit.overWater !== undefined && { overWater: unit.overWater }),
    ...(unit.submerged !== undefined && { submerged: unit.submerged }),
    ...(airborne !== undefined && { airborne }),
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
      const observation = {
        ...unitState(unit),
        ...(unit.containment && { containment: unit.containment }),
        id: unit.observationId ?? unit.nativeId?.toString() ?? unit.control?.instanceId,
        playerId,
        typeId: unit.typeId,
        position: unit.position,
        health: unit.health ?? undefined,
        ...(unit.targetKind && { targetKind: unit.targetKind }),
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
          ...(typeof building.structureReady === 'boolean' && { structureReady: building.structureReady }),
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
              kind: catalog.trainableKind(typeId) ?? catalog.structureKind(typeId),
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
    const queue = building.production?.map(item => catalog.trainableKind(item.typeId) ?? null) ?? null;
    if (types.size && queue === null) complete = false;
    if (!building.instanceId) {
      if (queue?.some(kind => kind !== null)) complete = false;
      continue;
    }
    const options = new Map<TrainableKind, number>();
    const disabled = new Map<TrainableKind, string>();
    for (const option of types.values()) {
      const kind = catalog.trainableKind(option.typeId);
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
  const dogs = new Map<string, Soldier>();
  const handles = new Map<Snapshot['units'][number], string>();
  let directAttack = demo,
    directBuildingAttack = false;
  for (const unit of snapshot.units) {
    // Demo non-infantry can receive movement orders without joining the
    // existing infantry list or advertising native weapons and abilities.
    if (
      demo &&
      unit.control &&
      !unit.containment &&
      unit.health &&
      unit.health.current > 0 &&
      (unit.targetKind === 'vehicle' || unit.targetKind === 'aircraft')
    ) {
      const id = unit.control.instanceId;
      handles.set(unit, id);
      actors.set(id, {
        ...unitState(unit),
        id,
        typeId: unit.typeId,
        health: unit.health,
        position: unit.position,
        abilities: [],
        stance: unit.control.stance,
      });
      continue;
    }
    const definition = gameObject(unit.typeId);
    const state = unitState(unit);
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
        ...state,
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
    const vehicle = catalog.vehicleKind(unit.typeId);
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
        ...state,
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
      catalog.trainableKind(unit.typeId) === 'vindicator'
    ) {
      const id = String(unit.nativeId);
      const canReturn = !!unit.nativeControl.abilities?.some(a => a.id === 'return' && a.target === 'none');
      aircraft.set(id, {
        ...state,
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
    const kind = catalog.infantryKind(unit.typeId);
    if (!kind) continue;
    const infantry = kind !== 'attack_dog';
    const id = demo ? unit.control?.instanceId : unit.nativeId?.toString();
    const control = demo ? unit.control : unit.nativeControl;
    if (id && control && !unit.containment) {
      handles.set(unit, id);
      const canAttack = canUseNative && attackEnabled && (unit.health?.current ?? 0) > 0;
      directAttack ||= canAttack;
      directBuildingAttack ||= canAttack && infantry;
      (infantry ? soldiers : dogs).set(id, {
        ...state,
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
  // Keep SDK unit iteration stable across versions: infantry precedes attack dogs.
  for (const [id, dog] of dogs) soldiers.set(id, dog);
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
      aircraft: aircraft.size ? aircraft : undefined,
      deployment: deployment.size ? deployment : undefined,
      terrain: map?.matchId === matchId ? map.terrain : undefined,
      observedUnits,
      visibleEnemies,
      buildings: observeBuildings(snapshot),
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
      demo || (canUseNative && (soldiers.size > 0 || aircraft.size > 0 || vehicles.size > 0 || actors.size > 0)),
    canTrain: (demo || canUseNative) && [...production.producers.values()].some(producer => producer.options.size > 0),
    canBuild: canUseNative && !!construction?.yards.size,
    directAttack,
    directBuildingAttack,
  };
}

export async function sendIntent(
  client: Pick<BridgeClient, 'feed' | 'orderUnit' | 'orderBuilding'> &
    Partial<Pick<BridgeClient, 'orderPlayer' | 'matchMap'>>,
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
  const expectedStatus = frame.world.source === 'demo' ? 'applied' : 'submitted';
  async function submit(request: Promise<OrderResult>): Promise<Submission> {
    const result = await request;
    if (!result.ok) return failure(result.reason);
    const { sequence, status } = result.receipt;
    if (status !== expectedStatus || !Number.isSafeInteger(sequence) || sequence <= intent.sequence)
      return { kind: 'unknown', reason: 'command_unconfirmed' };
    return { kind: 'submitted', sequence };
  }
  if ('protocolId' in intent) {
    if (!client.orderPlayer || !protocolAllowed(frame.world, intent.action.type, intent.protocolId))
      return { kind: 'unavailable', reason: 'protocol_unavailable' };
    return submit(
      client.orderPlayer({
        matchId: intent.matchId,
        action: { type: intent.action.type, protocolId: intent.protocolId },
      }),
    );
  }
  if ('buildingId' in intent) {
    const { action, buildingId, matchId } = intent;
    const send = (action: BuildingOrder['action']) => submit(client.orderBuilding({ matchId, buildingId, action }));
    const building = feed.snapshot?.buildings?.find(building => building.instanceId === buildingId);
    if (action.type === 'rally') {
      if (
        !frame.canTrain ||
        !frame.world.production?.producers.has(buildingId) ||
        !validDestination(frame.world, action.target)
      )
        return { kind: 'unavailable', reason: 'production_unavailable' };
      return send(action);
    }
    if ('itemId' in action) {
      if (frame.world.source !== 'demo' || feed.status.buildSupport !== 'supported' || !frame.canTrain)
        return { kind: 'unavailable', reason: 'production_unavailable' };
      if (!currentQueueTarget(frame.world, buildingId, action)) return { kind: 'busy', reason: 'queue_changed' };
      const { type, itemId } = action;
      return send({ type, itemId });
    }
    if (action.type === 'sell' || action.type === 'repair') {
      if (
        frame.world.source !== 'native' ||
        !nativeAvailable ||
        maintenanceReason(frame.world.maintenance?.get(buildingId), action)
      )
        return { kind: 'unavailable', reason: 'maintenance_unavailable' };
      return send(action);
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
      return send(action);
    }
    const type = building?.trainable?.find(
      option =>
        (action.type === 'place' || !productionReason(option)) &&
        (action.type === 'train'
          ? !option.structure && catalog.trainableKind(option.typeId) === action.kind
          : option.structure && catalog.structureKind(option.typeId) === action.kind),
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
    const { typeId } = type;
    if (action.type === 'place') {
      const { x, y, z } = action.position;
      return send({ type: 'place', typeId, position: { x, y, z } });
    }
    if (action.type === 'train') return send({ type: 'train', typeId, count: action.count });
    return send({ type: 'build', typeId });
  }
  const { action, matchId, unitId } = intent;
  const send = (action: UnitOrder['action']) => submit(client.orderUnit({ matchId, unitId, action }));
  if (action.type === 'evacuate') {
    if (!sameEvacuation(frame.world, unitId, action)) return { kind: 'unavailable', reason: 'evacuation_unavailable' };
    return send({ type: 'unload' });
  }
  if (action.type === 'use_ability') {
    const reason = abilityReason(
      frame.world.actors?.get(unitId),
      action,
      frame.world.visibleEnemies,
      frame.world.roster,
      frame.world.observedUnits,
      frame.world.terrain,
    );
    if (!frame.canControl || frame.world.source !== 'native' || reason)
      return { kind: 'unavailable', reason: reason ?? 'ability_unavailable' };
    const { target, abilityId } = action;
    return send({
      type: 'use_ability',
      abilityId,
      target:
        target.type === 'unit'
          ? { type: 'unit', targetId: target.targetId }
          : target.type === 'position'
            ? { type: 'position', x: target.x, y: target.y, z: target.z }
            : { type: 'none' },
    });
  }
  if (action.type === 'deploy' || action.type === 'deploy_core') {
    if (!frame.canControl || !sameDeployment(frame.world, unitId, action))
      return { kind: 'unavailable', reason: 'deployment_unavailable' };
    const { x, y, z } = action.position;
    return send({ type: 'use_ability', abilityId: 'deploy', target: { type: 'position', x, y, z } });
  }
  if (action.type === 'return_to_base') {
    if (frame.world.source !== 'native' || !frame.world.aircraft?.get(unitId)?.canReturn)
      return { kind: 'unavailable', reason: 'return_unavailable' };
    return send({ type: 'use_ability', abilityId: 'return', target: { type: 'none' } });
  }
  if (!frame.canControl) return { kind: 'unavailable', reason: 'command_unavailable' };
  if (action.type === 'group') {
    const reason = checkGroup(frame, unitId, action);
    if (reason === 'invalid_request' || reason === 'invalid_point') return { kind: 'rejected', reason };
    if (reason) return { kind: 'busy', reason };
    return send(action);
  }
  if (action.type === 'route') {
    if (!validRoute(unitId, action)) return { kind: 'rejected', reason: 'invalid_request' };
    for (const step of action.steps) {
      if (
        step.type === 'attack'
          ? checkAttack(frame, step.unitId, step)
          : !controllableUnit(frame.world, step.unitId) || !validDestination(frame.world, step.target, step.unitId)
      )
        return { kind: 'busy', reason: 'target_unavailable' };
    }
    return send(action);
  }
  if (action.type === 'attack') {
    const reason = checkAttack(frame, unitId, action);
    if (reason === 'direct_attack_unsupported') return { kind: 'unavailable', reason: 'command_unavailable' };
    if (reason) return { kind: 'busy', reason };
    return send(action);
  }
  const unit = controllableUnit(frame.world, unitId);
  if (!unit || (unit.health?.current ?? 1) <= 0) return { kind: 'busy', reason: 'unit_unavailable' };
  if (action.type === 'move') {
    if (!frame.world.terrain) return { kind: 'busy', reason: 'snapshot_changed' };
    if (!validDestination(frame.world, action.target, unitId)) return { kind: 'rejected', reason: 'invalid_point' };
  }
  if (action.type === 'formation') {
    if (!validFormation(unitId, action, frame.world)) return { kind: 'rejected', reason: 'invalid_request' };
    for (const id of action.members) {
      const member = controllableUnit(frame.world, id);
      if (!member || (member.health?.current ?? 1) <= 0) return { kind: 'busy', reason: 'unit_unavailable' };
    }
  }
  if (action.type === 'set_mode') {
    if (frame.world.source !== 'native' || typeof unit.alternateMode !== 'boolean')
      return { kind: 'unavailable', reason: 'mode_unavailable' };
    if (action.alternate === unit.alternateMode) return { kind: 'busy', reason: 'snapshot_changed' };
  }
  return send(action);
}

function failure(reason: OrderReason): Submission {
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

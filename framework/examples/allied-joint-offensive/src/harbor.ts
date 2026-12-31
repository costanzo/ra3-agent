import {
  arrivalRadius,
  createWorld,
  gameObject,
  inspectSite,
  propose,
  terrainAt,
  unitActionReason,
  type Action,
  type CommandResult,
  type Location,
  type Point,
  type Snapshot,
  type World,
} from '@ra3-agent/sdk';

type Coast = { post: Point; dock: Point };
type Phase = 'training' | 'travel' | 'deploying' | 'outpost' | 'building' | 'placing';
type Expansion = {
  coast: Coast;
  yard: string;
  factory?: string;
  existing: Set<string>;
  refineries: string[];
  phase: Phase;
  since: number;
  trainReceipt?: string;
  queued?: boolean;
  miner?: string;
  control?: string;
  destination?: Point;
  blocked: Point[];
  deployment?: Point;
  post?: { id: string; seenAt: number; reportsReadiness: boolean; waiting?: boolean };
  healthySince?: number;
  siteBlocked?: boolean;
  refused: Point[];
  placement?: {
    receipt: string;
    point: Point;
    item?: string;
    timedOut?: boolean;
    readySince?: number;
  };
};

const dock = 'AlliedNavalYard';
const legacyUnpackMs = 31000;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const local = (f: Snapshot, template: string) =>
  f.buildings.filter(
    b => b.ownership === 'local' && (b.health?.current ?? 1) > 0 && gameObject(b.typeId)?.template === template,
  );
const danger = (f: Snapshot, point: Point) =>
  f.enemies.some(u => distance(u.position, point) < 500) ||
  f.buildings.some(b => b.ownership === 'enemy' && distance(b.position, point) < 500);

function knownRoster(f: Snapshot) {
  const self = f.roster?.self;
  if (!self?.unitsComplete || !self.buildingsComplete || !f.constructionComplete) return;
  const units = f.observedUnits.filter(u => u.ownership === 'local');
  if (self.unitCount !== undefined && units.length !== self.unitCount) return;
  if (units.some(u => !u.id || !u.typeId || u.playerId !== self.id)) return;
  if (new Set(units.map(u => u.id)).size !== units.length) return;
  const handles = units.flatMap(u => (u.controlId ? [u.controlId] : []));
  if (new Set(handles).size !== handles.length) return;
  return units;
}

function inMineLane(f: Snapshot, point: Point) {
  return (
    local(f, 'AlliedRefinery').some(b => distance(b.position, point) <= 115) ||
    f.terrain?.landmarks?.oreNodes.some(n => distance(n, point) <= 85)
  );
}

function safeShore(f: Snapshot, p: Point) {
  if (danger(f, p) || inMineLane(f, p) || f.buildings.some(b => distance(p, b.position) < 165)) return false;
  const center = terrainAt(f, p);
  if (center.surface !== 'land' || center.z === undefined) return false;
  for (const dx of [-60, 0, 60])
    for (const dy of [-60, 0, 60]) {
      const t = terrainAt(f, { x: p.x + dx, y: p.y + dy });
      if (t.surface !== 'land' || t.z === undefined || Math.abs(t.z - center.z) > 12) return false;
    }
  return true;
}

// The construction queue belongs to the original yard. Only the site search
// uses the outpost as its center. Check a clear exit toward our open sea.
function sites(f: Snapshot, center: Point, coast: Coast, rejected: Point[]) {
  const outward = Math.sign(coast.dock.y - coast.post.y);
  const z = f.terrain?.waterHeight;
  if (!outward || z == null || !Number.isFinite(z)) return [];
  // AlliedOutPost.xml projects 390. Keep the entire rotated dock (radius
  // under 90) in range even when the miner stopped short of its waypoint.
  const candidates: Location[] = [];
  for (let dy = 300; dy >= 240; dy -= 10)
    for (const dx of [0, 60, -60, 120, -120, 180, -180]) {
      if (Math.hypot(dx, dy) + 90 > 390) continue;
      candidates.push({ x: center.x + dx, y: center.y + dy * outward, z });
    }
  const near = rejected.length ? { x: coast.dock.x + 120, y: coast.dock.y } : coast.dock;
  candidates.sort((a, b) => distance(a, near) - distance(b, near));
  const opts = {
    rejected,
    unitPositions: f.observedUnits.filter(u => !u.contained && !u.airborne).map(u => u.position),
  };
  const usable: Location[] = [];
  for (const position of candidates) {
    if (usable.some(p => distance(p, position) < 60) || danger(f, position)) continue;
    if (inspectSite(f, center, dock, position, opts)) continue;
    const water = (dx: number, dy: number) => {
      const t = terrainAt(f, { x: position.x + dx, y: position.y + dy * outward });
      return t.surface === 'water';
    };
    if (![150, 210, 270].every(dy => [-60, 0, 60].every(dx => water(dx, dy)))) continue;
    usable.push(position);
    if (usable.length === 2) break;
  }
  return usable;
}

// A short displacement along the same shore avoids a failed destination. The
// final build center always comes from the observed outpost, not a waypoint.
function landing(f: Snapshot, coast: Coast, blocked: Point[]) {
  return [0, 75, -75]
    .map(dx => ({ x: coast.post.x + dx, y: coast.post.y }))
    .find(p => blocked.every(b => distance(b, p) >= 60) && safeShore(f, p) && sites(f, p, coast, []).length >= 2);
}

function trackPost(id: string, seenAt: number, ready: boolean | undefined) {
  return { id, seenAt, reportsReadiness: ready !== undefined };
}

// The Command Hub appears at full health even while its build radius is inactive.
// Old recordings lack structureReady. Elapsed wall time alone cannot prove deployment.
function canPlaceAtPost(f: Snapshot, post: Snapshot['buildings'][number], tracked: NonNullable<Expansion['post']>) {
  if (!f.roster?.self.buildingsComplete || post.id !== tracked.id) return false;
  const control = f.maintenance?.some(
    b => b.id === tracked.id && b.typeId === post.typeId && (b.canSell || b.repairing !== undefined),
  );
  if (tracked.reportsReadiness) return post.structureReady === true && control !== false;
  return control === true && f.capturedAt - tracked.seenAt >= legacyUnpackMs;
}

/** One coastal expansion per match. A missing receipt is never permission to buy again. */
export class Harbor {
  private match?: string;
  private job?: Expansion;
  private pending?: { action: Action; sequence: number; time: number; item?: string };
  private stopped = false;

  constructor(private readonly log: (line: string) => void) {}

  get reservingDock(): boolean {
    return (
      !this.stopped &&
      !!this.job &&
      !this.job.siteBlocked &&
      this.job.phase !== 'building' &&
      this.job.phase !== 'placing'
    );
  }

  private finish(message: string): Action[] {
    this.stopped = true;
    this.pending = undefined;
    this.log('沿海扩建 · ' + message);
    return [];
  }

  private issue(f: Snapshot, action: Action, priority: number) {
    const order = propose(f, 'harbor-' + action.type, action, { priority });
    if (f.mode === 'control') {
      const item =
        action.type === 'place'
          ? f.buildings.find(b => b.id === action.buildingId && b.ownership === 'local')?.productionQueue?.[0]?.id
          : undefined;
      this.pending = { action: order, sequence: f.sequence, time: f.capturedAt, item };
    }
    return [order];
  }

  feedback(result: CommandResult) {
    const pending = this.pending;
    const job = this.job;
    const { action, sequence, status } = result;
    // A place submission is followed by a separate observation receipt.
    // A missing or unknown submission alone never permits another order.
    if (
      job?.placement?.receipt === result.id &&
      action.type === 'place' &&
      action.buildingId === job.yard &&
      action.kind === dock
    ) {
      if (status === 'confirmed') job.placement = undefined;
      else if (status === 'unknown' && result.reason === 'observation_timeout') job.placement.timedOut = true;
      return;
    }
    // The host can observe an entire training queue between two bot frames.
    if (
      job?.phase === 'training' &&
      job.trainReceipt === result.id &&
      action.type === 'train' &&
      action.kind === 'AlliedMiner' &&
      action.buildingId === job.factory &&
      status === 'confirmed'
    ) {
      job.queued = true;
      return;
    }
    if (
      !pending ||
      !job ||
      (sequence !== undefined && sequence !== pending.sequence) ||
      action.task?.id !== pending.action.task?.id ||
      action.task?.expiresAt !== pending.action.task?.expiresAt ||
      action.type !== pending.action.type
    )
      return;
    this.pending = undefined;
    if (status === 'skipped' && result.retryable !== false) {
      // Take a fresh identity baseline when the training proposal actually wins.
      if (action.type === 'train') this.job = undefined;
      return;
    }
    if (status === 'rejected' || status === 'skipped') {
      if (action.type === 'move' && status === 'rejected' && job.blocked.length < 2) {
        job.blocked.push(action.target);
        job.destination = undefined;
        return;
      }
      if (action.type === 'place' && status === 'rejected' && !job.refused.length) {
        job.refused.push(action.position);
        this.log('船坞放置被拒，复查备选水面');
        return;
      }
      this.finish('停止尝试 · ' + (result.reason ?? status));
      return;
    }
    if (status === 'unknown') this.log('沿海扩建回执未知，等待对局证据');
    job.since = pending.time;
    switch (action.type) {
      case 'train':
        job.trainReceipt = result.id;
        job.queued = status === 'confirmed';
        break;
      case 'move':
        job.destination = action.target;
        break;
      case 'use_ability':
        if (action.target.type === 'position') job.deployment = action.target;
        job.phase = 'deploying';
        break;
      case 'build':
        job.phase = 'building';
        break;
      case 'place':
        job.phase = 'placing';
        job.placement =
          status === 'submitted' && !job.refused.length
            ? { receipt: result.id, point: action.position, item: pending.item }
            : undefined;
        break;
    }
  }

  step(f: Snapshot, coast: Coast | undefined, canExpand: boolean, world = createWorld(f)): Action[] {
    if (this.match !== f.matchId) {
      this.match = f.matchId;
      this.job = undefined;
      this.pending = undefined;
      this.stopped = false;
    }
    if (this.stopped || f.source !== 'native') return [];
    const job = this.job;
    if (job?.control && f.manualUnits?.includes(job.control)) return this.finish('矿车已由玩家接管');
    if (this.pending || !f.terrain || !coast || (job && f.mode !== 'control')) return [];
    if (local(f, dock).length || f.structures.some(b => b.kind === dock)) {
      if (job) job.placement = undefined;
      if (!f.constructionComplete || f.yards.some(y => y.queue.some(q => q.kind === dock))) return [];
      return this.finish('已有己方船坞，建造队列已清空');
    }
    const funded =
      canExpand &&
      f.economy.complete &&
      !f.economy.inFlight &&
      f.producers.every(p => p.queue && !p.queue.includes(null));
    if (!job) {
      const { self } = world;
      const yard = self.mainBase;
      if (!yard?.id || !yard.yard?.available || !f.constructionComplete || yard.yard.costs[dock] === undefined)
        return [];
      // Resuming after a bot restart must not buy a duplicate prospector or dock.
      const post = local(f, 'AlliedOutpost').find(p => p.id && distance(p.position, coast.post) <= 180);
      const paid = yard.yard.queue.some(q => q.kind === dock);
      if (post?.id && (paid || funded) && f.mode === 'control') {
        const resumed: Expansion = {
          coast,
          yard: yard.id,
          existing: new Set(),
          refineries: [],
          blocked: [],
          refused: [],
          post: trackPost(post.id, f.capturedAt, post.structureReady),
          phase: paid ? 'building' : 'outpost',
          since: f.capturedAt,
        };
        this.job = resumed;
        this.log('沿海扩建 · 接续己方哨站 ' + post.id);
        return paid ? this.construct(f, world, resumed, false) : this.atOutpost(f, world, resumed, funded);
      }
      if (
        !funded ||
        !f.capabilities.canControl ||
        !f.capabilities.moveTo ||
        !f.capabilities.canBuild ||
        !f.capabilities.canTrain ||
        !f.terrain.landmarks?.oreNodes.length ||
        !!post ||
        f.yards.some(y => y.queue.length && y.clearance !== 'researching') ||
        f.producers.some(p => p.queue?.includes('AlliedMiner'))
      )
        return [];
      const roster = knownRoster(f);
      const refineries = local(f, 'AlliedRefinery');
      if (
        !roster ||
        refineries.length < 2 ||
        refineries.some(b => !b.id) ||
        roster.filter(u => gameObject(u.typeId)?.template === 'AlliedMiner' && (u.health?.current ?? 0) > 0).length < 2
      )
        return [];
      const factory = self.buildings.ofType('war_factory').available.filter(b => b.canTrain('AlliedMiner')).first;
      const order = factory?.train('AlliedMiner');
      if (
        !factory?.id ||
        !order ||
        (yard.yard.disabled?.includes(dock) && yard.yard.clearance !== 'researching') ||
        !landing(f, coast, [])
      )
        return [];
      if (f.mode === 'control')
        this.job = {
          coast,
          yard: yard.id,
          factory: factory.id,
          phase: 'training',
          since: f.capturedAt,
          blocked: [],
          refused: [],
          existing: new Set(roster.flatMap(u => (u.controlId ? [u.controlId, u.id!] : [u.id!]))),
          refineries: refineries.map(b => b.id!),
        };
      return this.issue(f, order, 86);
    }

    if (job.phase === 'outpost') return this.atOutpost(f, world, job, funded);
    if (job.phase === 'placing') {
      if (f.capturedAt - job.since > 90000) return this.finish('未确认船坞落地，保留建造队列');
      return this.retryPlacement(f, world, job);
    }
    if (job.phase === 'building') return this.construct(f, world, job, false);
    if (f.capturedAt - job.since > 90000) return this.finish('等待矿车与哨站超时，停止重复下单');
    const units = knownRoster(f);
    if (!units) return [];
    if (job.phase === 'deploying') {
      if (units.some(u => u.id === job.miner || u.controlId === job.control)) return [];
      const posts = local(f, 'AlliedOutpost').filter(
        b => job.deployment && distance(b.position, job.deployment) <= 100,
      );
      const post = posts[0];
      if (posts.length > 1) return this.finish('哨站身份变化');
      if (!post?.id) return [];
      job.post = trackPost(post.id, f.capturedAt, post.structureReady);
      job.phase = 'outpost';
      this.log('沿海扩建 · 确认矿车替换为己方哨站 ' + post.id);
      return this.atOutpost(f, world, job, funded);
    }

    const refineries = local(f, 'AlliedRefinery');
    if (refineries.length !== job.refineries.length || refineries.some(b => !b.id || !job.refineries.includes(b.id)))
      return this.finish('矿场变化，无法排除新配发的矿车');
    const miners = units.filter(u => gameObject(u.typeId)?.template === 'AlliedMiner' && (u.health?.current ?? 0) > 0);
    if (miners.filter(u => job.existing.has(u.id!)).length < 2) return this.finish('原有矿车不足两辆');
    const extra = miners.filter(u => !job.existing.has(u.id!) && (!u.controlId || !job.existing.has(u.controlId)));
    if (extra.length > 1) return this.finish('新增矿车身份不唯一');
    const miner = extra[0];
    if (
      miner &&
      (miner.contained || f.manualUnits?.includes(miner.controlId ?? miner.id!) || inMineLane(f, miner.position))
    )
      return this.finish('保护已接管或采矿中的车辆');
    if (job.phase === 'training') {
      if (f.producers.some(p => p.id !== job.factory && p.queue?.includes('AlliedMiner')))
        return this.finish('其他重工也在生产矿车');
      const queue = f.producers.find(p => p.id === job.factory)?.queue;
      if (!queue) return [];
      if (queue.includes('AlliedMiner')) {
        if (queue.length > 1 || (miner && !job.queued)) return this.finish('无法区分额外矿车的来源');
        job.queued = true;
        return [];
      }
      if (!job.queued || !miner) return [];
      const factory = local(f, 'AlliedWarFactory').find(b => b.id === job.factory);
      if (!factory || distance(factory.position, miner.position) > 240) return this.finish('未在重工出口确认新矿车');
      job.miner = miner.id;
      job.control = miner.controlId;
      job.phase = 'travel';
      job.since = f.capturedAt;
      this.log('沿海扩建 · 已确认额外矿车 ' + job.miner);
    }
    if (!miner || miner.id !== job.miner) return this.finish('保护身份不明的车辆');
    if (!miner.controlId) return [];
    job.control ??= miner.controlId;
    if (miner.controlId !== job.control || job.existing.has(job.control)) return this.finish('矿车控制权已变化');
    const actor = f.actors?.find(a => a.id === job.control);
    if (!actor?.available || !f.capabilities.canControl) return [];
    if (
      actor.typeId !== miner.typeId ||
      distance(actor.position, miner.position) > 1 ||
      actor.deploying ||
      (actor.movement && inMineLane(f, actor.movement.target))
    )
      return this.finish('矿车已在执行其他任务');
    if (!actor.abilities.some(a => a.id === 'deploy' && a.target === 'position')) return [];
    const unit = world.self.units.available.filter(u => u.id === job.miner && u.controlId === job.control).first;
    if (!unit || danger(f, job.coast.post)) return [];
    if (job.destination && distance(actor.position, job.destination) > arrivalRadius) {
      const motion = actor.movement;
      if (
        !motion ||
        (motion.state !== 'stuck' && motion.state !== 'failed') ||
        distance(motion.target, job.destination) > arrivalRadius
      )
        return [];
      job.blocked.push(job.destination);
      job.destination = undefined;
      if (job.blocked.length >= 3) return this.finish('岸点连续受阻，停止调度矿车');
      this.log('沿海扩建 · 矿车受阻，改用相邻岸点');
    }
    const destination = job.destination ?? landing(f, job.coast, job.blocked);
    if (!destination) return [];
    if (distance(actor.position, destination) > arrivalRadius) {
      const move = unit.moveTo(destination);
      return unitActionReason(f, move) ? [] : this.issue(f, move, 54);
    }
    if (!safeShore(f, actor.position) || sites(f, actor.position, job.coast, []).length < 2) {
      // Arrival has a tolerance. The truck can stop on a slope even when the waypoint is flat.
      job.blocked.push(destination);
      job.destination = undefined;
      if (job.blocked.length >= 3) return this.finish('没有可用的部署岸点');
      return [];
    }
    const deploy = unit.useAbility('deploy', { type: 'position', ...actor.position });
    return deploy ? this.issue(f, deploy, 58) : [];
  }

  private retryPlacement(f: Snapshot, world: World, job: Expansion): Action[] {
    const previous = job.placement;
    if (!previous) return [];
    if (!f.constructionComplete || !f.roster?.self.buildingsComplete) {
      previous.readySince = undefined;
      return [];
    }
    const yard = f.yards.find(y => y.id === job.yard);
    const building = f.buildings.find(b => b.id === job.yard && b.ownership === 'local');
    if (
      !building ||
      !yard ||
      yard.queue.length !== 1 ||
      yard.queue[0].kind !== dock ||
      !yard.queue[0].ready ||
      (previous.item !== undefined && building.productionQueue?.[0]?.id !== previous.item)
    )
      return this.finish('船坞队列已变化，停止换址');
    if (!previous.timedOut) return [];
    previous.readySince ??= f.capturedAt;
    if (!yard.available || f.capturedAt - previous.readySince < 1000) return [];
    if (!job.refused.length) {
      job.refused.push(previous.point);
      this.log('原船坞仍待放置，复查备选水面');
    }
    return this.construct(f, world, job, false);
  }

  private atOutpost(f: Snapshot, world: World, job: Expansion, funded: boolean): Action[] {
    // Reserve funds briefly. A healthy site allows prepayment during deployment.
    job.siteBlocked = !job.miner || f.capturedAt - job.since > 12000;
    const roster = knownRoster(f);
    if (!roster || (job.miner && roster.some(u => u.id === job.miner || u.controlId === job.control))) {
      job.healthySince = undefined;
      return [];
    }
    const post = local(f, 'AlliedOutpost').find(b => b.id === job.post?.id);
    if (!post) return this.finish('哨站已不在己方建筑名单中');
    if (!post.health || !(post.health.max > 0 && post.health.current === post.health.max)) {
      job.healthySince = undefined;
      return [];
    }
    job.healthySince ??= f.capturedAt;
    if (!funded || f.capturedAt - job.healthySince < 2000 || local(f, 'AlliedRefinery').length < 2) return [];
    job.siteBlocked = true;
    return this.construct(f, world, job, true);
  }

  private construct(f: Snapshot, world: World, job: Expansion, buy: boolean): Action[] {
    const tracked = job.post;
    if (!tracked) return [];
    const post = local(f, 'AlliedOutpost').find(b => b.id === tracked.id);
    if (!post) return [];
    tracked.reportsReadiness ||= post.structureReady !== undefined;
    const yard = world.self.buildings.filter(b => b.id === job.yard).first;
    if (!yard?.yard?.available || !f.constructionComplete) return [];
    const queue = yard.yard.queue;
    if (buy ? queue.length : !queue.some(q => q.kind === dock && q.ready)) return [];
    // First placement, resume, and every alternate all pass this same check.
    if (!buy && !canPlaceAtPost(f, post, tracked)) {
      if (!tracked.waiting) this.log('沿海扩建 · 船坞已就绪，等待哨站 ' + tracked.id + ' 展开');
      tracked.waiting = true;
      return [];
    }
    if (tracked.waiting) {
      this.log('沿海扩建 · 哨站 ' + tracked.id + ' 已就绪，复查船坞水面');
      tracked.waiting = false;
    }
    const options = sites(f, post.position, job.coast, job.refused);
    const position = options[0];
    if (!position || (buy && options.length < 2)) return [];
    if (buy && !yard.yard.disabled?.includes(dock)) job.siteBlocked = false;
    const action = yard.construct(dock, position);
    if (action?.type !== (buy ? 'build' : 'place')) return [];
    return this.issue(f, action, buy ? 87 : 96);
  }
}

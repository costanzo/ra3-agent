import type { CombatEvaluator } from './combat-evaluator';
import type {
  MatchObservations,
  ObservedBuilding,
  Soldier,
  SquadDecision,
  SquadIntent,
  SquadMember,
  WorldView,
} from '../../core/contracts';
import { directPathStep, movementStep } from '../../core/movement';
import { withinRadius } from '../../core/spatial';

const SLOT_OFFSETS = [0, 100, -100];
const RECRUIT_RADIUS = 450;
const RETREAT_HOLD_MS = 4000;

export function selectSquad(world: WorldView, manual?: ReadonlySet<string>): SquadMember[] {
  const available = [...world.soldiers.values()].filter(unit => !manual?.has(unit.id));
  return formSquad(available);
}

export function defendBase(world: WorldView, reserved: ReadonlySet<string>, yard: ObservedBuilding): SquadMember[] {
  const { x, y } = yard.position;
  const distance = (unit: Soldier) => Math.hypot(unit.position.x - x, unit.position.y - y);
  const available = [...world.soldiers.values()]
    .filter(unit => !reserved.has(unit.id) && withinRadius(unit.position, yard.position, RECRUIT_RADIUS))
    .sort((a, b) => distance(a) - distance(b));
  return formSquad(available);
}

function formSquad(available: readonly Soldier[]): SquadMember[] {
  const leader = available[0];
  if (!leader) return [];
  const { x, y } = leader.position;
  return available
    .filter(unit => Math.hypot(unit.position.x - x, unit.position.y - y) <= RECRUIT_RADIUS)
    .slice(0, SLOT_OFFSETS.length)
    .map((unit, index) => ({ id: unit.id, home: unit.position, rally: { x: x + SLOT_OFFSETS[index], y } }));
}

export function updateSquad(
  world: WorldView,
  members: readonly SquadMember[],
  manual: ReadonlySet<string>,
  reinforce: boolean,
): SquadMember[] {
  const { infantryRoster } = world;
  const assigned = new Set(members.map(member => member.id));
  const reserves = [...world.soldiers.values()].filter(unit => !assigned.has(unit.id) && !manual.has(unit.id));
  return members.map(member => {
    if (!infantryRoster || infantryRoster.has(member.id)) {
      return member.missing ? { ...member, missing: undefined } : member;
    }
    if (!member.missing) return { ...member, missing: true };
    if (!reinforce) return member;
    const index = reserves.findIndex(
      unit => Math.hypot(unit.position.x - member.rally.x, unit.position.y - member.rally.y) <= RECRUIT_RADIUS,
    );
    if (index < 0) return member;
    const [unit] = reserves.splice(index, 1);
    return { id: unit.id, home: unit.position, rally: member.rally };
  });
}

export function decideSquad(
  world: WorldView,
  members: readonly SquadMember[],
  retreatUntil: number,
  blocked: ReadonlySet<string>,
  evaluate: CombatEvaluator,
  path?: MatchObservations['path'],
): SquadDecision {
  const present = members.flatMap(member => {
    const unit = world.soldiers.get(member.id);
    return unit ? [{ member, unit }] : [];
  });
  const assessment = evaluate(
    present.map(({ unit }) => unit),
    world.visibleEnemies,
  );
  if (assessment === 'outmatched' || assessment === 'low_health') {
    retreatUntil = world.capturedAt + RETREAT_HOLD_MS;
  }

  const retreating = world.capturedAt < retreatUntil;
  const eligible = present.filter(({ member }) => !blocked.has(member.id));
  const moves: SquadIntent[] = [];
  let moving = false;
  const holds: SquadIntent[] = [];
  const intent = (unit: Soldier, reason: SquadIntent['reason'], action: SquadIntent['action']): SquadIntent => ({
    matchId: world.matchId,
    sequence: world.sequence,
    unitId: unit.id,
    reason,
    action,
  });
  for (const { member, unit } of eligible) {
    const target = retreating ? member.home : member.rally;
    const step = movementStep(
      world,
      unit,
      target,
      () => path?.nextStep(unit.position, target) ?? directPathStep(unit.position, target),
    );
    if (step.state === 'move') moves.push(intent(unit, retreating ? 'retreat' : 'rally', step.action));
    else if (step.state === 'moving') moving = true;
    else if (unit.stance && unit.stance !== 'hold_ground') {
      holds.push(intent(unit, retreating ? 'retreat' : 'holding', { type: 'hold_ground' }));
    }
  }
  const phase = retreating ? 'retreat' : moves.length || moving ? 'rally' : 'hold';
  return { phase, size: present.length, retreatUntil, next: moves[0] ?? holds[0] ?? null } as const;
}

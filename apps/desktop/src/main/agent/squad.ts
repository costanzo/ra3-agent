import type { CombatEvaluator } from './combat-evaluator';
import type { Direction, Position, Soldier, WorldView } from './world';
import type { Intent } from './commands';

const SLOT_OFFSETS = [0, 100, -100];
const RECRUIT_RADIUS = 450;
const ARRIVAL_TOLERANCE = 60;
const RETREAT_HOLD_MS = 4000;

export interface SquadMember {
  id: string;
  home: Position;
  rally: Position;
}

export function selectSquad(world: WorldView): SquadMember[] {
  const available = [...world.soldiers.values()];
  const leader = available[0];
  if (!leader) return [];
  const { x, y } = leader.position;
  return available
    .filter(unit => Math.hypot(unit.position.x - x, unit.position.y - y) <= RECRUIT_RADIUS)
    .slice(0, SLOT_OFFSETS.length)
    .map((unit, index) => ({ id: unit.id, home: unit.position, rally: { x: x + SLOT_OFFSETS[index], y } }));
}

export function decideSquad(
  world: WorldView, members: readonly SquadMember[], retreatUntil: number, blocked: ReadonlySet<string>,
  evaluate: CombatEvaluator,
) {
  const present = members.flatMap(member => {
    const unit = world.soldiers.get(member.id);
    return unit ? [{ member, unit }] : [];
  });
  const assessment = evaluate(present.map(({ unit }) => unit), world.visibleEnemies);
  if (assessment === 'outmatched' || assessment === 'low_health') {
    retreatUntil = world.capturedAt + RETREAT_HOLD_MS;
  }

  const retreating = world.capturedAt < retreatUntil;
  const eligible = present.filter(({ member }) => !blocked.has(member.id));
  const moves: Intent[] = [];
  const holds: Intent[] = [];
  const intent = (unit: Soldier, reason: Intent['reason'], action: Intent['action']): Intent => ({
    matchId: world.matchId, sequence: world.sequence, unitId: unit.id, reason, action,
  });
  for (const { member, unit } of eligible) {
    const direction = stepTowards(unit.position, retreating ? member.home : member.rally);
    if (direction) moves.push(intent(unit, retreating ? 'retreat' : 'rally', { type: 'move', direction }));
    else if (unit.stance && unit.stance !== 'hold_ground') {
      holds.push(intent(unit, retreating ? 'retreat' : 'holding', { type: 'hold_ground' }));
    }
  }
  const phase = retreating ? 'retreat' : moves.length ? 'rally' : 'hold';
  return { phase, size: present.length, retreatUntil, next: moves[0] ?? holds[0] ?? null } as const;
}

function stepTowards(from: Position, to: Position): Direction | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) <= ARRIVAL_TOLERANCE) return;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'up' : 'down';
}

import { attackProfile, type Snapshot, type Unit } from '@ra3-agent/sdk';
import { distance, harvester } from './config';

type Enemy = Snapshot['enemies'][number];

// Steam TUC 1.12 unit templates and their demo aliases. These are estimates
// for an infantry force. A visible unit's actual weapon target is unknown.
const melee = new Set(['0xDDFC28DE', 'AttackDog', '0x33026FA1', '0xA768E216']); // dog, bear, shinobi
const meleeDistance = attackProfile({ kind: 'attack_dog' }, { targetKind: 'infantry' })?.orderRange ?? 0;
const commandos = new Set(['0x53E0EB12', '0x174F874F', '0x6586A5A0']);
const antiInfantry = new Set([
  '0x139CBC97',
  'Peacekeeper',
  '0x0FB02C55',
  'ImperialWarrior',
  '0x19AB11AF', // conscript
  '0x3E11865D', // Tesla trooper
  '0xC3986ED4',
  'MechaTengu',
  '0x60F0B4E9', // sickle
  '0xD741D327', // terror drone
  '0x1C331EB6',
  '0x4068B3D7', // riptide
]);
const engineers = new Set(['0xE1E9179B', '0xA08AABD3', '0x20DBDFCC']);
const ids = new Intl.Collator('en', { numeric: true });

function priority(e: Enemy, fighters: readonly Unit[]) {
  const type = e.typeId ?? '';
  if (melee.has(type) && fighters.some(u => distance(u.position, e.position) <= meleeDistance)) return 0;
  if (commandos.has(type)) return 1;
  if (antiInfantry.has(type)) return 2;
  if (harvester(e) || melee.has(type)) return 3;
  return engineers.has(type) ? 5 : 4;
}

// Rank once per frame. Actors keep their own range, weapon preference and
// refusal checks, but share a finishing order regardless of firing position.
export function rankedEnemies(frame: Snapshot, live: readonly Unit[], impacts: ReadonlyMap<Enemy, number>) {
  let enemies = frame.enemies.filter(e => (e.health?.current ?? 1) > 0);
  if (frame.capabilities.directAttack) {
    const fighters = live.filter(u => u.kind !== 'attack_dog');
    enemies = enemies
      .map(e => ({ e, impact: impacts.get(e) ?? Number.MAX_VALUE, rank: priority(e, fighters) }))
      .sort(
        (a, b) =>
          a.impact - b.impact ||
          a.rank - b.rank ||
          (a.e.health?.current ?? Number.MAX_VALUE) - (b.e.health?.current ?? Number.MAX_VALUE) ||
          (a.e.playerId ?? 0) - (b.e.playerId ?? 0) ||
          ids.compare(a.e.id ?? '', b.e.id ?? ''),
      )
      .map(row => row.e);
  }
  return enemies.map(e => (!e.targetKind && harvester(e) ? { ...e, targetKind: 'vehicle' as const } : e));
}

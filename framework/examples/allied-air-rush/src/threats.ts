import type { Point, Snapshot } from '@ra3-agent/sdk';
import { clearance } from '../../allied-infantry-rush/src/movement';

type Enemy = Snapshot['enemies'][number];

const factories = new Set([
  'war_factory',
  'SovietWarFactory',
  '0xA689B39A',
  '0x144D8BAC',
  '0xD50C222E',
  '0x351C460D',
  '0x236185A4',
  '0x8209C058',
  '0x3DC8001A',
  '0x5B66BA3F',
  '0x3C9FFD45',
]);
const mechCore = '0xA02E31D3';
const light = new Set(['0xC3986ED4', 'MechaTengu', '0x60F0B4E9', '0x4068B3D7', '0x1C331EB6', '0xD741D327']);
// The vehicle target class also includes ships, mobile bases and building cores.
// Only field combat vehicles warrant interrupting a push to await support.
const combatVehicles = new Set([
  ...light,
  'GuardianTank',
  '0x07B91527',
  '0x52BFE9C5',
  '0xD48ED838',
  '0xBB06395A', // Allies
  'HammerTank',
  '0x94B3590B',
  '0x9E45383C',
  '0x911C7E98',
  '0x821381DE',
  '0x522BCB61', // Soviets
  'TsunamiTank',
  '0xCEB7DA1F',
  '0xBA8E535F',
  '0x59908E62',
  '0x90B81D3C',
  '0x6E8C5FFF', // Empire
]);
const antiAir = new Set([
  '0x3C82B910',
  '0x7F54CED1',
  '0x522BCB61',
  '0xCCBD2C91',
  '0xBB06395A',
  '0x6E8C5FFF',
  '0xB142DEC6',
  '0x2C358C61',
  '0x9C5D3BB8',
  '0xD81C1012',
  '0x2E211A99',
]);
const flak = new Set(['0xEE3E07BD', '0x1769BE29', '0x89AE48EA', '0xA459EF98']);
export const factory = (b: Snapshot['buildings'][number]) =>
  b.ownership === 'enemy' && factories.has(b.typeId ?? '') && alive(b);
export const alive = (u: { readonly health?: { readonly current: number } }) => (u.health?.current ?? 1) > 0;
export const antiInfantry = (e: Enemy) => light.has(e.typeId ?? '');
export const armor = (e: Enemy) =>
  e.targetKind === 'vehicle' && !e.airborne && combatVehicles.has(e.typeId ?? '') && alive(e);

// A sighting can change investment or veto a flight. Only current visible objects can be attacked.
export class Threats {
  private readonly zones = new Map<string, { position: Point; radius: number; until: number }>();
  private armorUntil = 0;
  private scouted = false;
  armorExpected = false;
  infantryOnly = false;
  airDenied = false;

  update(frame: Snapshot) {
    const now = frame.capturedAt;
    for (const [id, z] of this.zones) if (now >= z.until) this.zones.delete(id);
    const buildings = frame.buildings.filter(b => b.ownership === 'enemy');
    const seen = buildings.filter(alive);
    if (seen.some(factory) || frame.enemies.some(e => armor(e) || (e.typeId === mechCore && alive(e))))
      this.armorUntil = now + 30000;
    this.armorExpected = now < this.armorUntil;
    this.scouted ||= seen.some(b => b.constructionYard) && seen.length >= 3;
    this.infantryOnly =
      this.scouted && !this.armorExpected && frame.enemies.some(e => e.targetKind === 'infantry' && alive(e));
    for (const [objects, stationary] of [
      [buildings, true],
      [frame.enemies, false],
    ] as const) {
      for (const e of objects) {
        const type = e.typeId ?? '';
        const key = [stationary, e.playerId, e.id ?? [e.position.x, e.position.y]].join('/');
        // The same Tengu template can appear without a ground target kind after takeoff.
        const interceptor =
          !('ownership' in e) &&
          (type === '0xC3986ED4' || type === 'MechaTengu') &&
          (e.airborne || e.targetKind !== 'vehicle');
        if (
          !alive(e) ||
          !(stationary ? flak.has(type) : (antiAir.has(type) && !('airborne' in e && e.airborne)) || interceptor)
        ) {
          this.zones.delete(key);
          continue;
        }
        this.zones.set(key, {
          position: e.position,
          radius: stationary ? 440 : interceptor || type === '0x3C82B910' || type === '0x7F54CED1' ? 750 : 350,
          until: now + (stationary ? 30000 : 6500),
        });
      }
    }
    const origin = frame.structures.find(b => b.kind === 'airfield')?.position ?? frame.yards[0]?.position;
    const goals = [...frame.enemies.filter(armor), ...seen.filter(b => factory(b) || b.constructionYard)];
    this.airDenied =
      !!origin && this.zones.size > 0 && (goals.length === 0 || goals.every(e => this.unsafe(origin, e.position)));
  }

  unsafe(from: Point, to: Point) {
    for (const z of this.zones.values()) if (clearance(from, to, z.position) < z.radius) return true;
    return false;
  }
}

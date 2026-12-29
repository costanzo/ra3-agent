import { terrainAt, type Point, type Snapshot } from '@ra3-agent/sdk';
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
const barracks = new Set([
  '0x04F32965',
  '0x509BD329',
  '0x9841C73C',
  '0xD2F9ED39',
  '0x80D4EA1E',
  '0xC8AA2152',
  '0xC1F60C86',
  '0xE8B04E87',
  'barracks',
  'AlliedBarracks',
]);
const mines = new Set([
  '0x5D02B20C',
  '0xD25BEE6C',
  '0x8ECE261C',
  '0xB8C56CA3',
  '0xD28A8AB1',
  '0x301A7EAE',
  '0xC45AAEAB',
  '0xA6449D0A',
  '0x1FA7A15A',
  'refinery',
  'AlliedRefinery',
]);
const shipyards = new Set([
  '0x263DA9AF',
  '0x7848F598',
  '0x1556764C',
  '0x481671E5',
  '0xB784A041',
  '0x6E1ABB35',
  '0x75DDD9D1',
  '0x047BE6CA',
]);
type Building = Snapshot['buildings'][number];
export const infantryProducer = (b: Building) => barracks.has(b.typeId ?? '');
export const warrior = (e: Enemy) =>
  e.targetKind === 'infantry' &&
  !e.airborne &&
  alive(e) &&
  (e.typeId === '0x0FB02C55' || e.typeId === 'ImperialWarrior');
export const tengu = (e: Enemy) => e.typeId === '0xC3986ED4' || e.typeId === 'MechaTengu';
export function seaRank(b: Building) {
  if (mines.has(b.typeId ?? '')) return 0;
  if (shipyards.has(b.typeId ?? '')) return 1;
  return b.constructionYard ? 2 : 3;
}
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
  productionSeen = false;
  private readonly flying = new Set<string>();
  private mechUntil = 0;
  prioritizeFactory = false;
  private readonly grounded = new Map<string, number>();

  // A landing Tengu can still be switching mode when the next command reaches the game.
  settled(e: Enemy, now: number) {
    const id = e.playerId + '/' + e.id;
    if (!tengu(e) || !this.flying.has(id)) return true;
    return now - (this.grounded.get(id) ?? now) >= 1800;
  }
  armorExpected = false;
  infantryOnly = false;
  airDenied = false;
  offshore: Building[] = [];
  seaStalled = false;
  private siege?: { id: string; best: number; since: number };

  update(frame: Snapshot) {
    const now = frame.capturedAt;
    for (const [id, z] of this.zones) if (now >= z.until) this.zones.delete(id);
    const buildings = frame.buildings.filter(b => b.ownership === 'enemy');
    const seen = buildings.filter(alive);
    if (seen.some(factory) || frame.enemies.some(e => armor(e) || ((tengu(e) || e.typeId === mechCore) && alive(e))))
      this.armorUntil = now + 30000;
    this.armorExpected = now < this.armorUntil;
    if (frame.enemies.some(e => alive(e) && (tengu(e) || armor(e)))) this.mechUntil = now + 45000;
    this.prioritizeFactory = now < this.mechUntil;
    this.productionSeen ||= seen.some(b => factory(b) || infantryProducer(b)) || this.armorExpected;
    for (const e of frame.enemies) {
      if (!tengu(e) || !e.id) continue;
      const id = e.playerId + '/' + e.id;
      if (e.airborne) {
        this.flying.add(id);
        this.grounded.delete(id);
      } else if (armor(e) && this.flying.has(id) && !this.grounded.has(id)) this.grounded.set(id, now);
    }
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
          type === '0x3C82B910' ||
          type === '0x7F54CED1' ||
          (!('ownership' in e) && tengu(e) && (e.airborne || e.targetKind !== 'vehicle'));
        if (
          !alive(e) ||
          !(stationary ? flak.has(type) : (antiAir.has(type) && !('airborne' in e && e.airborne)) || interceptor)
        ) {
          this.zones.delete(key);
          continue;
        }
        this.zones.set(key, {
          position: e.position,
          radius: stationary ? 440 : interceptor ? 750 : 350,
          until: now + (stationary ? 30000 : 6500),
        });
      }
    }
    const origin = frame.structures.find(b => b.kind === 'airfield')?.position ?? frame.yards[0]?.position;
    const vehicles = frame.enemies.filter(armor);
    this.offshore = seen
      .filter(b => b.id && b.playerId !== undefined && b.health && terrainAt(frame, b.position).surface === 'water')
      .sort((a, b) => seaRank(a) - seaRank(b) || a.health!.current - b.health!.current);
    const goals = [...vehicles, ...seen.filter(b => factory(b) || b.constructionYard), ...this.offshore];
    // A repair back to full health is not progress. Only a new low resets the timer.
    const site = this.offshore.find(b => origin && !this.unsafe(origin, b.position));
    if (!site || vehicles.length || seen.some(b => !this.offshore.includes(b) && (factory(b) || infantryProducer(b)))) {
      this.siege = undefined;
    } else {
      const id = site.playerId + '/' + site.id;
      if (this.siege?.id !== id || site.health!.current < this.siege.best)
        this.siege = { id, best: site.health!.current, since: now };
    }
    this.seaStalled = !!this.siege && now - this.siege.since >= 30000;
    this.airDenied =
      !!origin && this.zones.size > 0 && (goals.length === 0 || goals.every(e => this.unsafe(origin, e.position)));
  }

  unsafe(from: Point, to: Point) {
    for (const z of this.zones.values()) if (clearance(from, to, z.position) < z.radius) return true;
    return false;
  }
}

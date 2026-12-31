import type { CatalogData, CatalogPack, GameObjectDefinition } from './catalog';
import {
  isRecord,
  isStringList,
  isText,
  optionalFlag,
  validateWeaponData,
  validUnitDetails,
} from './catalog-detail-validation';

const resemblesId = (key: string) => /^0x[0-9a-f]{8}$/i.test(key);
const validId = (id: string) => typeof id === 'string' && id !== '0x00000000' && /^0x[A-F0-9]{8}$/.test(id);
const factions = ['allies', 'soviet', 'japan'];

function validateWeapons({ objects, veterancy, shrinkRay, weaponCatalog }: CatalogData) {
  validateWeaponData(weaponCatalog);
  const { loadouts, modifiers, unmapped } = weaponCatalog;
  const shrink = modifiers.AttributeMod_AlliedSupportAircraftShrinkRay;
  if (
    veterancy.heroicRange !== modifiers.Unit_Heroic?.range ||
    veterancy.heroicRateOfFire !== modifiers.Unit_Heroic.rateOfFire ||
    veterancy.veteranDamage !== modifiers.Unit_Veteran?.damage ||
    (['damage', 'rateOfFire', 'range'] as const).some(field => shrinkRay[field] !== shrink?.[field])
  )
    throw new Error('Order modifiers differ from the EA weapon catalog');
  for (const { template, category, attack } of objects) {
    if (!Object.hasOwn(loadouts, template) && (attack || category === 'unit' || !unmapped.includes(template)))
      throw new Error('Missing weapon loadout ' + template);
  }
}

function validateProfiles({ units, objects, weaponCatalog: weapons }: CatalogData) {
  const seen = new Map<string, string>();
  const aliases = new Map<string, string>();
  const bases = new Map(units.filter(u => u.template === u.family).map(u => [u.template, u]));
  for (const form of units) {
    const id = form.template;
    const loadout = weapons.loadouts[id];
    if (
      seen.has(id) ||
      !isText(id) ||
      resemblesId(id) ||
      bases.get(form.family)?.faction !== form.faction ||
      !Object.hasOwn(weapons.loadouts, id) ||
      loadout.path !== form.path ||
      !factions.includes(form.faction) ||
      !['infantry', 'naval', 'vehicle', 'support', 'air', 'core', 'campaign', 'spawned'].includes(form.category) ||
      !isStringList(form.kindOf) ||
      loadout.kindOf.length !== form.kindOf.length ||
      loadout.kindOf.some((tag, i) => tag !== form.kindOf[i])
    )
      throw new Error('Invalid unit profile ' + id);
    seen.set(id, form.faction);
    for (const alias of [form.name, form.english]) {
      if (!isText(alias) || resemblesId(alias) || (aliases.has(alias) && aliases.get(alias) !== form.family))
        throw new Error('Invalid unit profile alias ' + id);
      aliases.set(alias, form.family);
    }
    const weapon = form.crusher?.weapon;
    if (
      !validUnitDetails(form) ||
      (weapon !== null && (!isText(weapon) || !Object.hasOwn(weapons.weapons, weapon))) ||
      loadout.kindOf.some(tag => tag.includes('$'))
    )
      throw new Error('Incomplete unit profile ' + id);
  }
  for (const o of objects) {
    if (o.category === 'unit' && seen.get(o.template) !== o.faction)
      throw new Error('Missing unit profile ' + o.template);
    for (const key of [o.template, o.demo, o.kind]) {
      if (key && aliases.has(key) && aliases.get(key) !== o.template) throw new Error('Ambiguous identifier ' + key);
    }
  }
}

/** Apply identical relationship checks during the build and before constructing any runtime index. */
export function validateCatalog(input: unknown): asserts input is CatalogPack {
  const pack = input as CatalogPack;
  if (
    pack?.version?.schemaVersion !== 1 ||
    pack.version.gameVersion !== 'steam_tuc_112' ||
    !isText(pack.version.sourceRevision) ||
    pack.version.sourceRevision !== pack.data?.weaponCatalog?.sourceRevision ||
    typeof pack.version.contentHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(pack.version.contentHash) ||
    ![pack.data.objects, pack.data.units, pack.data.protocols].every(
      a => Array.isArray(a) && a.length && a.every(isRecord),
    )
  )
    throw new Error('Invalid catalog version or data');
  const { objects, protocols, veterancy, shrinkRay } = pack.data;
  if (
    ![veterancy?.veteranDamage, veterancy?.heroicRange, veterancy?.heroicRateOfFire].every(
      n => Number.isFinite(n) && n >= 1,
    )
  )
    throw new Error('Invalid veterancy bonuses');
  if (
    ![shrinkRay?.range, shrinkRay?.damage].every(n => n > 0 && n < 1 && Number.isFinite(n)) ||
    !Number.isFinite(shrinkRay?.rateOfFire) ||
    shrinkRay.rateOfFire < 1
  )
    throw new Error('Invalid shrink ray modifiers');
  const ids = new Set<string>();
  const known = new Map(objects.map(o => [o.id, o]));
  const keys = new Map<string, GameObjectDefinition>();
  const opening = new Set<string>();
  function register(id: string) {
    if (!validId(id) || ids.has(id)) throw new Error('Invalid or repeated ID ' + id);
    ids.add(id);
  }
  for (const o of objects) {
    register(o.id);
    if (
      ![o.name, o.template, o.kind].every(isText) ||
      (o.demo !== undefined && !isText(o.demo)) ||
      (!factions.includes(o.faction) && !(o.category === 'building' && o.faction === 'neutral')) ||
      (o.control !== undefined && !['infantry', 'vehicle', 'aircraft'].includes(o.control)) ||
      ![o.water, o.yard, o.deploysYard].every(optionalFlag) ||
      ![o.variants, o.products, o.requires].every(a => a === undefined || isStringList(a)) ||
      (o.abilities !== undefined && !Array.isArray(o.abilities)) ||
      (o.mode !== undefined &&
        (!isRecord(o.mode) || 'hash' in o.mode || ![o.mode.normal, o.mode.alternate].every(isText))) ||
      !['unit', 'building'].includes(o.category)
    )
      throw new Error('Invalid object ' + o.id);
    for (const id of o.variants ?? []) register(id);
    for (const key of [o.template, o.demo, o.kind]) {
      if (!key) continue;
      if (resemblesId(key)) throw new Error('Ambiguous identifier ' + key);
      const previous = keys.get(key);
      if (previous && previous !== o && (key !== o.kind || key !== previous.kind || o.name !== previous.name))
        throw new Error('Ambiguous identifier ' + key);
      keys.set(key, o);
    }
    if ((o.variants?.length || o.products?.length) && o.category !== 'building')
      throw new Error('Invalid producer or variant ' + o.id);
    if (
      o.upgrade !== undefined &&
      (!isText(o.upgrade?.label) ||
        !Array.isArray(o.upgrade.anyOf) ||
        !o.upgrade.anyOf.length ||
        !o.upgrade.anyOf.every(validId))
    )
      throw new Error('Invalid upgrade ' + o.id);
    const skills = new Set();
    for (const skill of o.abilities ?? []) {
      if (
        !isText(skill?.id) ||
        !isText(skill.label) ||
        'hash' in skill ||
        'type' in skill ||
        skills.has(skill.id) ||
        !['none', 'position', 'infantry', 'enemy_vehicle'].includes(skill.target)
      )
        throw new Error('Invalid ability ' + o.id);
      skills.add(skill.id);
    }
    const offered = new Set();
    for (const id of o.products ?? []) {
      if (offered.has(id)) throw new Error('Duplicate product ' + id + ' at ' + o.id);
      offered.add(id);
      const item = known.get(id);
      if (
        !item ||
        item.cost === undefined ||
        !Number.isSafeInteger(item.cost) ||
        item.cost < 0 ||
        item.faction !== o.faction
      )
        throw new Error('Invalid product ' + id + ' at ' + o.id);
    }
    for (const id of o.requires ?? []) {
      const prerequisite = known.get(id);
      if (prerequisite?.category !== 'building' || prerequisite.faction !== o.faction || prerequisite === o)
        throw new Error('Invalid prerequisite ' + id);
    }
    const canDeploy = o.category === 'unit' && o.abilities?.some(a => a.id === 'deploy' && a.target === 'position');
    if (o.deploysYard && !canDeploy) throw new Error('Invalid yard deployment ' + o.id);
    if (o.deploysInto !== undefined) {
      const building = known.get(o.deploysInto);
      if (
        !canDeploy ||
        o.deploysYard ||
        building?.category !== 'building' ||
        building.yard ||
        building.faction !== o.faction
      )
        throw new Error('Invalid deployment target ' + o.deploysInto + ' at ' + o.id);
    }
    if (o.attack !== undefined) {
      if (!isRecord(o.attack) || !optionalFlag(o.attack.airOnly)) throw new Error('Invalid attack limits ' + o.id);
      const validLimit = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff;
      const { airOnly, alternate } = o.attack;
      if (o.category !== 'unit' || !!o.mode !== (alternate !== undefined))
        throw new Error('Invalid attack limits ' + o.id);
      for (const w of [o.attack, ...(alternate === undefined || alternate === null ? [] : [alternate])]) {
        if (
          !validLimit(w.range) ||
          (w.air !== null && !validLimit(w.air)) ||
          (airOnly && w.air === null) ||
          (w.weaponRange !== undefined && !validLimit(w.weaponRange)) ||
          (w.weaponAir !== undefined && (!validLimit(w.weaponAir) || w.air === null)) ||
          (w.minimumRange !== undefined &&
            (!validLimit(w.minimumRange) ||
              w.minimumRange > 0xffff ||
              w.minimumRange > Math.min(w.weaponRange ?? w.range, w.weaponAir ?? w.air ?? Infinity))) ||
          [w.damage, w.airDamage].some(n => n !== undefined && (!Number.isFinite(n) || n < 0))
        )
          throw new Error('Invalid attack limits ' + o.id);
      }
    }
  }
  for (const p of protocols) {
    register(p.id);
    if (
      !isText(p.name) ||
      !factions.includes(p.faction) ||
      typeof p.active !== 'boolean' ||
      ![p.rank, p.family].every(n => Number.isInteger(n) && n >= 0 && n <= 255)
    )
      throw new Error('Invalid protocol ' + p.id);
    if (p.opening !== undefined) {
      if (!isText(p.opening) || p.faction !== 'allies' || opening.has(p.opening))
        throw new Error('Invalid opening protocol ' + p.id);
      opening.add(p.opening);
    }
  }

  validateWeapons(pack.data);
  validateProfiles(pack.data);
}

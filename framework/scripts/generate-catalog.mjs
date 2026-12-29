import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const snapshot = JSON.parse(await readFile(new URL('../../contracts/weapon-catalog.json', import.meta.url), 'utf8'));
const roster = JSON.parse(await readFile(new URL('../../contracts/unit-catalog.json', import.meta.url), 'utf8'));

// Only ship the mechanical data, not the site's prose or its separate weapon summaries.
function unitProfiles(objects, weapons, catalog) {
  if (catalog.sourceRevision !== weapons.sourceRevision) throw new Error('Unit and weapon XML revisions differ');
  const seen = new Set();
  const profiles = [];
  const factions = { allies: 'allies', soviets: 'soviet', empire: 'japan' };
  for (const unit of catalog.units) {
    const faction = factions[unit.faction];
    if (!faction) throw new Error('Invalid unit faction ' + unit.template);
    for (const { id, ...form } of unit.forms) {
      const loadout = weapons.loadouts[id];
      if (seen.has(id) || !loadout || loadout.path !== form.path) throw new Error('Invalid unit profile ' + id);
      seen.add(id);
      const { crusher, armors } = form;
      if (
        ![form.sight, form.shroudRange, form.health, crusher?.crusherLevel, crusher?.crushableLevel].every(
          Number.isFinite,
        ) ||
        !form.geometry.length ||
        !form.speeds.length ||
        (crusher.weapon && !Object.hasOwn(weapons.weapons, crusher.weapon)) ||
        loadout.kindOf.some(tag => tag.includes('$')) ||
        !armors.some(armor => armor.condition === 'NORMAL') ||
        new Set(armors.map(armor => armor.condition)).size !== armors.length ||
        armors.some(
          a =>
            ![a.default, a.scalar, a.side, a.rear, ...Object.values(a.damage)].every(n => Number.isFinite(n) && n >= 0),
        )
      )
        throw new Error('Incomplete unit profile ' + id);
      profiles.push({
        template: id,
        family: unit.template,
        name: unit.name,
        english: unit.english,
        category: unit.category,
        faction,
        kindOf: loadout.kindOf,
        ...form,
        powers: unit.powers.map(({ id, target, reload }) => ({ id, target, reload })),
      });
    }
    if (!unit.forms.some(f => f.id === unit.template)) throw new Error('Missing base form ' + unit.template);
  }
  for (const o of objects)
    if (o.category === 'unit' && !seen.has(o.template)) throw new Error('Missing unit profile ' + o.template);
  return profiles;
}

function validateWeapons({ objects, veterancy, shrinkRay }, { loadouts, weapons, modifiers, unmapped }) {
  const shrink = modifiers.AttributeMod_AlliedSupportAircraftShrinkRay;
  if (
    veterancy.heroicRange !== modifiers.Unit_Heroic.range ||
    veterancy.heroicRateOfFire !== modifiers.Unit_Heroic.rateOfFire ||
    veterancy.veteranDamage !== modifiers.Unit_Veteran.damage ||
    ['damage', 'rateOfFire', 'range'].some(field => shrinkRay[field] !== shrink[field])
  )
    throw new Error('Order modifiers differ from the EA weapon catalog');
  for (const { template, category, attack } of objects) {
    if (!Object.hasOwn(loadouts, template) && (attack || category === 'unit' || !unmapped.includes(template)))
      throw new Error('Missing weapon loadout ' + template);
  }
  for (const [name, { slots, effects = [] }] of Object.entries(loadouts)) {
    for (const { weapon } of [...slots, ...effects]) {
      if (!Object.hasOwn(weapons, weapon)) throw new Error('Unknown weapon ' + weapon + ' on ' + name);
    }
  }
}

export function generate({ objects, protocols, veterancy, shrinkRay }, weapons = snapshot, units = roster) {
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
  const ids = new Set();
  const known = new Map(objects.map(o => [o.id, o]));
  const keys = new Map();
  const productIds = new Set();
  const opening = {};
  const validId = id => /^0x[A-F0-9]{8}$/.test(id);
  function register(id) {
    if (!validId(id) || ids.has(id)) throw new Error('Invalid or repeated ID ' + id);
    ids.add(id);
  }
  for (const o of objects) {
    register(o.id);
    for (const id of o.variants ?? []) register(id);
    if (!o.name || !o.template || !['unit', 'building'].includes(o.category)) throw new Error('Invalid object ' + o.id);
    for (const key of [o.template, o.demo, o.kind].filter(Boolean)) {
      const previous = keys.get(key);
      if (previous && previous !== o && (key !== o.kind || key !== previous.kind || o.name !== previous.name))
        throw new Error('Ambiguous identifier ' + key);
      keys.set(key, o);
    }
    if ((o.variants?.length || o.products?.length) && o.category !== 'building')
      throw new Error('Invalid producer or variant ' + o.id);
    if (o.upgrade && (!o.upgrade.anyOf.length || !o.upgrade.anyOf.every(validId)))
      throw new Error('Invalid upgrade ' + o.id);
    const skills = new Set();
    for (const skill of o.abilities ?? []) {
      if (
        !skill.id ||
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
      if (!item || !Number.isSafeInteger(item.cost) || item.cost < 0 || item.faction !== o.faction)
        throw new Error('Invalid product ' + id + ' at ' + o.id);
      productIds.add(id);
    }
    for (const id of o.requires ?? [])
      if (known.get(id)?.category !== 'building') throw new Error('Invalid prerequisite ' + id);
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
    if (o.attack) {
      const validLimit = n => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff;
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
    if (p.opening) {
      if (p.faction !== 'allies' || Object.hasOwn(opening, p.opening))
        throw new Error('Invalid opening protocol ' + p.id);
      opening[p.opening] = Number(p.id);
    }
  }
  validateWeapons({ objects, veterancy, shrinkRay }, weapons);
  const profiles = unitProfiles(objects, weapons, units);
  const union = category =>
    Array.from(
      new Set(
        objects
          .filter(o => o.category === category && productIds.has(o.id))
          .map(o => JSON.stringify(o.kind ?? o.template)),
      ),
    ).join(' | ');
  // Dispatch details belong to the launcher, never to the Bot interface.
  const entries = objects.map(({ abilities, mode, ...o }) => ({
    ...o,
    kind: o.kind ?? o.template,
    abilities: abilities?.map(({ id, label, target }) => ({ id, label, target })),
    mode: mode && { normal: mode.normal, alternate: mode.alternate },
  }));
  return [
    '// Generated from contracts/game-catalog.json, contracts/unit-catalog.json and contracts/weapon-catalog.json',
    "import type { GameObjectDefinition, ProtocolDefinition } from '../catalog';",
    "import type { UnitProfile } from '../unit-profile';",
    "import type { WeaponCatalog } from '../weapon-catalog';",
    'export type UnitTemplate = ' + profiles.map(u => JSON.stringify(u.template)).join(' | ') + ';',
    'export const units: readonly UnitProfile[] = ' + JSON.stringify(profiles) + ';',
    'export const weaponCatalog: WeaponCatalog = ' + JSON.stringify(weapons) + ';',
    'export type TrainableKind = ' + union('unit') + ';',
    'export type Structure = ' + union('building') + ';',
    'export const objects: readonly GameObjectDefinition[] = ' + JSON.stringify(entries) + ';',
    'export const protocols: readonly ProtocolDefinition[] = ' + JSON.stringify(protocols) + ';',
    'export const veterancy = ' + JSON.stringify(veterancy) + ' as const;',
    'export const shrinkRay = ' + JSON.stringify(shrinkRay) + ' as const;',
    'export const opening = ' + JSON.stringify(opening) + ' as const;',
  ].join('\n');
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(await readFile(new URL('../../contracts/game-catalog.json', import.meta.url), 'utf8'));
  const out = new URL('../sdk/src/generated/', import.meta.url);
  await mkdir(out, { recursive: true });
  await writeFile(new URL('catalog.ts', out), generate(catalog));
}

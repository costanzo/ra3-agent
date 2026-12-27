import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export function generate({ objects, protocols }) {
  const ids = new Set();
  const known = new Map(objects.map(o => [o.id, o]));
  const keys = new Map();
  const productIds = new Set();
  const ranges = {};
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
      const { range, air, airOnly } = o.attack;
      const validLimit = n => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff;
      if (
        o.category !== 'unit' ||
        !validLimit(range) ||
        (air !== null && !validLimit(air)) ||
        (airOnly && air === null)
      )
        throw new Error('Invalid attack limits ' + o.id);
      ranges[o.kind ?? o.template] = range;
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
    '// Generated from contracts/game-catalog.json',
    "import type { GameObjectDefinition, ProtocolDefinition } from '../catalog';",
    'export type TrainableKind = ' + union('unit') + ';',
    'export type Structure = ' + union('building') + ';',
    'export const objects: readonly GameObjectDefinition[] = ' + JSON.stringify(entries) + ';',
    'export const protocols: readonly ProtocolDefinition[] = ' + JSON.stringify(protocols) + ';',
    'export const ranges = ' + JSON.stringify(ranges) + ' as const;',
    'export const opening = ' + JSON.stringify(opening) + ' as const;',
  ].join('\n');
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(await readFile(new URL('../../contracts/game-catalog.json', import.meta.url), 'utf8'));
  const out = new URL('../sdk/src/generated/', import.meta.url);
  await mkdir(out, { recursive: true });
  await writeFile(new URL('catalog.ts', out), generate(catalog));
}

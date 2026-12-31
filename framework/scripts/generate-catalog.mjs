import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const snapshot = JSON.parse(await readFile(new URL('../../contracts/weapon-catalog.json', import.meta.url), 'utf8'));
const roster = JSON.parse(await readFile(new URL('../../contracts/unit-catalog.json', import.meta.url), 'utf8'));

// Only ship the mechanical data, not the site's prose or its separate weapon summaries.
function unitProfiles(weapons, catalog) {
  if (catalog.sourceRevision !== weapons.sourceRevision) throw new Error('Unit and weapon XML revisions differ');
  const profiles = [];
  const factions = { allies: 'allies', soviets: 'soviet', empire: 'japan' };
  for (const unit of catalog.units) {
    const faction = factions[unit.faction];
    if (!faction) throw new Error('Invalid unit faction ' + unit.template);
    for (const { id, ...form } of unit.forms) {
      const loadout = weapons.loadouts[id];
      if (!loadout) throw new Error('Missing weapon loadout ' + id);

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
  return profiles;
}

// Strip native dispatch parameters before packaging. All consumers build their indexes at load time.
export function projectCatalog({ objects, protocols, veterancy, shrinkRay }, weapons = snapshot, units = roster) {
  const entries = objects.map(({ abilities, mode, ...o }) => ({
    ...o,
    kind: o.kind ?? o.template,
    abilities: abilities?.map(({ id, label, target }) => ({ id, label, target })),
    mode: mode && { normal: mode.normal, alternate: mode.alternate },
  }));
  const data = {
    objects: entries,
    units: unitProfiles(weapons, units),
    protocols,
    veterancy,
    shrinkRay,
    weaponCatalog: weapons,
  };
  const version = {
    schemaVersion: 1,
    gameVersion: 'steam_tuc_112',
    sourceRevision: weapons.sourceRevision,
    contentHash: createHash('sha256').update(JSON.stringify(data)).digest('hex'),
  };
  return { version, data };
}

export function catalogTypes({ objects, units, protocols }) {
  const productIds = new Set(objects.flatMap(o => o.products ?? []));
  const union = category =>
    [
      ...new Set(objects.filter(o => o.category === category && productIds.has(o.id)).map(o => JSON.stringify(o.kind))),
    ].join(' | ');
  const opening = Object.fromEntries(protocols.filter(p => p.opening).map(p => [p.opening, Number(p.id)]));
  return [
    '// Public SDK types only. The data is distributed separately as JSON.',
    'export type UnitTemplate = ' + units.map(u => JSON.stringify(u.template)).join(' | ') + ';',
    'export type TrainableKind = ' + union('unit') + ';',
    'export type Structure = ' + union('building') + ';',
    'export type OpeningProtocols = Readonly<' + JSON.stringify(opening) + '>;',
    '',
  ].join('\n');
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(await readFile(new URL('../../contracts/game-catalog.json', import.meta.url), 'utf8'));
  const out = new URL('../sdk/src/generated/', import.meta.url);
  const pack = projectCatalog(catalog);
  await mkdir(out, { recursive: true });
  await writeFile(new URL('catalog.ts', out), catalogTypes(pack.data));
  await writeFile(new URL('default.catalog.json', out), JSON.stringify(pack));
}

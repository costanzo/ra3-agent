import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadGameData, validateGameData } from './game-data.mjs';

function assemble(data) {
  const profiles = validateGameData(data);
  const { manifest, technologies, modifiers, loadouts, weapons } = data;
  const { sourceRevision, gameVersion } = manifest;
  const { objects: names, terms, protocols: labels } = data[manifest.defaultLocale];
  const { Unit_Veteran: veteran, Unit_Heroic: heroic, AttributeMod_AlliedSupportAircraftShrinkRay: shrink } = modifiers;
  if (!veteran || !heroic || !shrink) throw new Error('Missing order modifiers in modifiers.json');

  function object(row, category) {
    const { id, template, nameKey, faction, control, deploysYard, deploysInto, water, ...identity } = row;
    const { requires, upgrade } = technologies.requirements[template] ?? {};
    const { abilities, mode } = data.abilities[template] ?? {};
    return {
      id,
      template,
      // Replay v1 hashes serialized field order. These two flags historically preceded the name.
      ...((nameKey ?? template) === 'AlliedMCV' && { deploysYard }),
      ...(template === 'SovietNavalYard' && { water }),
      name: names[nameKey ?? template],
      faction,
      category,
      ...identity,
      ...data.production[template],
      requires,
      upgrade: upgrade && { anyOf: technologies.upgrades[upgrade], label: terms[upgrade] },
      attack: data.attackLimits[template],
      control,
      deploysYard,
      deploysInto,
      water,
      abilities: abilities?.map(({ id, label, target }) => ({ id, label: terms[label], target })),
      mode: mode && { normal: terms[mode.normal], alternate: terms[mode.alternate] },
    };
  }

  return {
    game: {
      gameVersion,
      objects: [...data.units.map(row => object(row, 'unit')), ...data.buildings.map(row => object(row, 'building'))],
      protocols: data.protocols.map(({ id, ...rest }) => ({ id, name: labels[id], ...rest })),
      veterancy: { veteranDamage: veteran.damage, heroicRange: heroic.range, heroicRateOfFire: heroic.rateOfFire },
      shrinkRay: { range: shrink.range, damage: shrink.damage, rateOfFire: shrink.rateOfFire },
    },
    unit: {
      sourceRevision,
      units: data.roster.map(({ template, category }) => {
        const profile = profiles.get(template);
        return {
          ...profile,
          category,
          name: names[template],
          english: data['en-US'].objects[template],
          forms: profile.forms.map(form => ({
            ...form,
            armors: form.armors.map(binding => ({ ...binding, ...data.armors[binding.id] })),
          })),
        };
      }),
    },
    weapon: { sourceRevision, unmapped: loadouts.unmapped, modifiers, loadouts: loadouts.loadouts, weapons },
  };
}

const sources = assemble(await loadGameData());

export function readCatalogSource(name) {
  return structuredClone(sources[name]);
}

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

// Native dispatch is validated separately and never enters the public model.
export function projectCatalog(game = sources.game, weapons = sources.weapon, units = sources.unit) {
  const { objects, protocols, veterancy, shrinkRay, gameVersion } = game;
  const data = {
    objects: objects.map(({ abilities, mode, ...o }) => ({ ...o, kind: o.kind ?? o.template, abilities, mode })),
    units: unitProfiles(weapons, units),
    protocols,
    veterancy,
    shrinkRay,
    weaponCatalog: weapons,
  };
  const version = {
    schemaVersion: 1,
    gameVersion,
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = new URL('../sdk/src/generated/', import.meta.url);
  const pack = projectCatalog();
  await mkdir(out, { recursive: true });
  await writeFile(new URL('catalog.ts', out), catalogTypes(pack.data));
  await writeFile(new URL('default.catalog.json', out), JSON.stringify(pack));
}

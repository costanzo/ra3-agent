import { readFile } from 'node:fs/promises';
import Ajv from '@redocly/ajv';

async function json(path) {
  const source = await readFile(new URL('../../game-data/' + path, import.meta.url), 'utf8');
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(path + ': ' + error.message, { cause: error });
  }
}

const ajv = new Ajv({ strict: true, ownProperties: true });
for (const key of ['manifest', 'catalog', 'units', 'loadouts', 'weapons', 'modifiers']) {
  ajv.addSchema(await json('schemas/' + key + '.schema.json'), key);
}

function check(schema, path, value) {
  const validate = ajv.getSchema(schema);
  if (!validate) throw new Error('Missing schema for ' + path);
  if (!validate(value)) {
    const { instancePath, message, params } = validate.errors[0];
    throw new Error(path + instancePath + ' ' + message + ' ' + JSON.stringify(params));
  }
}

function resources(manifest) {
  const { catalog, locales, dispatch, unitNotes, weaponLabels } = manifest;
  return { ...catalog, ...locales, dispatch, unitNotes, weaponLabels };
}

export async function loadGameData() {
  const manifest = await json('manifest.json');
  // Only follow known paths for this source format and native profile.
  check('manifest', 'manifest.json', manifest);
  const files = await Promise.all(
    Object.entries(resources(manifest)).map(async ([key, path]) => [key, await json(path)]),
  );
  return { manifest, ...Object.fromEntries(files) };
}

function unique(rows, field, domain) {
  const keys = new Map();
  for (const row of rows) {
    if (keys.has(row[field])) throw new Error('Duplicate ' + domain + ' ' + row[field]);
    keys.set(row[field], row);
  }
  return keys;
}

function knownKeys(table, keys, domain) {
  for (const key of Object.keys(table)) {
    if (!keys.has(key)) throw new Error('Unknown ' + domain + ' key ' + key);
  }
}

function exactKeys(table, keys, domain) {
  knownKeys(table, keys, domain);
  for (const key of keys) {
    if (!Object.hasOwn(table, key)) throw new Error('Missing ' + domain + ' key ' + key);
  }
}

function validateActions({ abilities, technologies, dispatch }) {
  const terms = new Set();
  const powers = new Set();
  const modes = new Set();
  const types = { none: [4], position: [0, 1, 3], infantry: [2], enemy_vehicle: [2] };
  for (const [template, entry] of Object.entries(abilities)) {
    if (entry.mode) {
      modes.add(template);
      terms.add(entry.mode.normal);
      terms.add(entry.mode.alternate);
    }
    for (const { id, label, target } of entry.abilities ?? []) {
      terms.add(label);
      if (id === 'unload') {
        if (target !== 'none') throw new Error('Invalid unload target on ' + template);
        continue;
      }
      powers.add(id);
      if (!types[target].includes(dispatch.abilities[id]?.type)) throw new Error('Invalid dispatch for ' + id);
    }
  }
  exactKeys(dispatch.abilities, powers, 'dispatch.abilities');
  exactKeys(dispatch.modes, modes, 'dispatch.modes');
  const upgrades = new Set(
    Object.values(technologies.requirements)
      .map(row => row.upgrade)
      .filter(Boolean),
  );
  exactKeys(technologies.upgrades, upgrades, 'technologies.upgrades');
  return new Set([...terms, ...upgrades]);
}

function validateProfiles(data) {
  const roster = unique(data.roster, 'template', 'roster template');
  unique(data.roster, 'slug', 'unit slug');
  const profiles = unique(data.unitProfiles.units, 'template', 'unit profile');
  const families = new Set(roster.keys());
  exactKeys(data.unitNotes, families, 'unitNotes');
  const forms = new Map();
  const armors = new Set();
  const labels = new Set();
  for (const template of families) {
    const profile = profiles.get(template);
    if (!profile) throw new Error('Missing unit profile ' + template);
    for (const form of profile.forms) {
      if (forms.has(form.id)) throw new Error('Duplicate unit form ' + form.id);
      forms.set(form.id, template);
      for (const binding of form.armors) armors.add(binding.id);
    }
    for (const { id, forms: owners } of profile.weapons) {
      if (!Object.hasOwn(data.weapons, id) || owners.some(owner => forms.get(owner) !== template))
        throw new Error('Invalid weapon reference ' + id + ' on ' + template);
      labels.add(id);
    }
    for (const { form } of profile.production) {
      if (forms.get(form) !== template) throw new Error('Invalid production form ' + form + ' on ' + template);
    }
  }
  if (profiles.size !== roster.size) throw new Error('Unit profile outside roster');
  for (const { template, nameKey } of data.units) {
    if (forms.get(template) !== (nameKey ?? template)) throw new Error('Invalid unit family for ' + template);
  }
  exactKeys(data.armors, armors, 'armors');
  exactKeys(data.weaponLabels, labels, 'weaponLabels');
  return profiles;
}

// Check source-only relationships here. The SDK validates the public data again at load time.
export function validateGameData(data) {
  const { manifest, units, buildings, protocols } = data;
  check('manifest', 'manifest.json', manifest);
  for (const [key, path] of Object.entries(resources(manifest))) {
    let schema = 'catalog#/definitions/' + key;
    if (Object.hasOwn(manifest.locales, key)) schema = 'catalog#/definitions/locale';
    if (['unitProfiles', 'roster', 'armors'].includes(key)) schema = 'units#/definitions/' + key;
    if (['loadouts', 'weapons', 'modifiers'].includes(key)) schema = key;
    check(schema, path, data[key]);
  }

  const templates = unique([...units, ...buildings], 'template', 'template');
  const unitKeys = new Set(units.map(u => u.template));
  knownKeys(data.production, templates, 'production');
  knownKeys(data.technologies.requirements, templates, 'technologies.requirements');
  knownKeys(data.attackLimits, unitKeys, 'attackLimits');
  knownKeys(data.abilities, unitKeys, 'abilities');
  const terms = validateActions(data);
  const profiles = validateProfiles(data);
  const names = new Set([...profiles.keys(), ...buildings.map(b => b.template)]);
  const ids = new Set(unique(protocols, 'id', 'protocol').keys());
  for (const locale of Object.keys(manifest.locales)) {
    exactKeys(data[locale].objects, names, locale + '.objects');
    exactKeys(data[locale].protocols, ids, locale + '.protocols');
    exactKeys(data[locale].terms, terms, locale + '.terms');
  }
  return profiles;
}

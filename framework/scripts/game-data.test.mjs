import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadGameData, validateGameData } from './game-data.mjs';
import { projectCatalog } from './generate-catalog.mjs';

const sources = await loadGameData();

function reject(change, expected) {
  const data = structuredClone(sources);
  change(data);
  assert.throws(() => validateGameData(data), expected);
}

test('manifest pins supported resources and rejects invalid versions or paths before joining', () => {
  reject(d => (d.manifest.schemaVersion = 2), /manifest.json\/schemaVersion/);
  reject(d => (d.manifest.gameVersion = 'unknown'), /manifest.json\/gameVersion/);
  reject(d => (d.manifest.sourceRevision = 'latest'), /manifest.json\/sourceRevision/);
  reject(d => (d.manifest.catalog.units = '../contracts/openapi.yaml'), /manifest.json\/catalog\/units/);
  reject(d => (d.manifest.dispatch = 'profiles/other/dispatch.json'), /manifest.json\/dispatch/);
});

test('domain validation catches duplicates, broken joins and accidental private fields', () => {
  reject(d => d.units.push(d.units[0]), /Duplicate template/);
  reject(d => (d.production.missing = { cost: 1 }), /Unknown production key missing/);
  reject(d => (d.units[0].cost = 1), /units.json.*cost/);
  reject(d => delete d.technologies.upgrades.heightened_clearance, /Missing technologies.upgrades/);
  reject(d => (d.roster[1].slug = d.roster[0].slug), /Duplicate unit slug/);
  reject(d => (d.units[0].nameKey = 'AlliedMiner'), /Invalid unit family/);
  reject(d => delete d.armors.CryoBeamFrozenArmor, /Missing armors/);
  reject(d => (d.unitProfiles.units[0].forms[0].armors[0].rear = 1), /unit-profiles.json.*rear/);
  reject(d => (d.modifiers.Unit_Heroic.range = '1.25'), /modifiers.json.*range/);
  reject(d => (d.loadouts.loadouts.AlliedMiner.slots = {}), /loadouts.json.*slots/);
  reject(d => (d.weapons.AlliedScoutInfantryMaul.hash = '0x12345678'), /weapons.json.*hash/);
});

test('translations must cover all families, protocols, terms and site labels', () => {
  reject(d => delete d['en-US'].objects.AlliedMiner, /Missing en-US.objects key AlliedMiner/);
  reject(d => delete d['zh-CN'].protocols[d.protocols[0].id], /Missing zh-CN.protocols/);
  reject(d => delete d['en-US'].terms.bark, /Missing en-US.terms key bark/);
  reject(d => (d['zh-CN'].terms.bark = ' '), /zh-CN.json.*bark/);
  reject(d => delete d.unitNotes.AlliedMiner, /Missing unitNotes/);
  reject(d => delete d.weaponLabels.AlliedScoutInfantryMaul, /Missing weaponLabels/);
});

test('native dispatch matches actions but stays outside the SDK and replay archive', () => {
  reject(d => (d.abilities.AlliedScoutInfantry.abilities[0].hash = '0x12345678'), /abilities.json.*hash/);
  reject(d => delete d.dispatch.abilities.bark, /Invalid dispatch for bark/);
  reject(d => (d.dispatch.abilities.bark.type = 2), /Invalid dispatch for bark/);
  reject(d => (d.dispatch.abilities.unload = d.dispatch.abilities.bark), /Unknown dispatch.abilities key unload/);
  reject(d => delete d.dispatch.modes.AlliedEngineer, /Missing dispatch.modes key AlliedEngineer/);
  const pack = projectCatalog();
  const serialized = JSON.stringify(pack);
  for (const entry of [...Object.values(sources.dispatch.abilities), ...Object.values(sources.dispatch.modes)]) {
    assert.ok(!serialized.includes(entry.hash), entry.hash);
  }
  assert.ok(!serialized.includes(sources.unitNotes.AlliedScoutInfantry.description));
  assert.equal(pack.version.gameVersion, sources.manifest.gameVersion);
  assert.equal(pack.version.sourceRevision, sources.manifest.sourceRevision);
});

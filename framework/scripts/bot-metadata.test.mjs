import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  embedBotMetadata,
  metadataBanner,
  metadataLabel,
  readProjectMetadata,
  readScriptMetadata,
} from './bot-metadata.mjs';
import { discoverExamples, packExamples } from './examples.mjs';
import { catalogTypes, projectCatalog } from './generate-catalog.mjs';
import { validateCatalog } from '../sdk/dist/catalog-validation.js';

function generate(...sources) {
  const pack = projectCatalog(...sources);
  validateCatalog(pack);
  return pack;
}

const bot = {
  id: 'test.example',
  name: '测试机器人',
  version: '1.2.0-rc.1+test',
  description: '守卫基地',
  author: '小张',
  faction: 'allies',
  tags: ['步兵', '防守'],
  apiVersion: 2,
  homepage: 'https://example.org/',
};

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'ra3-metadata-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: join(root, '改名.cjs'), manifest: join(root, 'bot.json') };
}

test('project metadata survives bundling, renaming and repeated injection without evaluating the script', async t => {
  const { root, file, manifest } = await workspace(t);
  const meta = { ...bot, description: '*/ throw Error("not code"); /*' };
  const source = '#!/usr/bin/env node\r\nthrow new Error("do not execute");';
  await writeFile(file, source);
  await writeFile(manifest, '\ufeff' + JSON.stringify({ $schema: './bot.schema.json', ...meta }));
  assert.deepEqual(await readProjectMetadata(root), meta);
  await embedBotMetadata(root, file);
  assert.deepEqual(await readScriptMetadata(file), meta);
  const compiled = await readFile(file, 'utf8');
  assert.equal(compiled.split('*/').length, 2);
  assert.ok(compiled.startsWith('#!/usr/bin/env node\r\n/* ==RA3Bot=='));
  await embedBotMetadata(root, file);
  assert.equal(await readFile(file, 'utf8'), compiled);
  await writeFile(manifest, JSON.stringify(bot));
  await embedBotMetadata(root, file);
  assert.deepEqual(await readScriptMetadata(file), bot);
  assert.equal((await readFile(file, 'utf8')).split('/* ==RA3Bot==').length, 2);
  assert.equal(metadataLabel(bot), '测试机器人 v1.2.0-rc.1+test');
});

test('rejects missing, invalid, truncated and misplaced headers without executing user code', async t => {
  const { root, file } = await workspace(t);
  await assert.rejects(readProjectMetadata(root), /bot\.json/);
  assert.throws(() => metadataBanner({ ...bot, apiVersion: undefined }), /apiVersion/);
  const banner = metadataBanner(bot);
  for (const source of [
    'throw new Error("legacy")',
    '/* ==RA3Bot== { ==/RA3Bot== */',
    banner.slice(0, -3),
    'const value = ' + JSON.stringify(banner),
    ' '.repeat(16 * 1024) + banner,
    banner.replace('"apiVersion": 2', '"apiVersion": -1'),
  ]) {
    await writeFile(file, source);
    await assert.rejects(readScriptMetadata(file), /RA3Bot|apiVersion/);
  }
  await writeFile(file, '\ufeff' + banner.replaceAll('\n', '\r\n') + '\n' + 'x'.repeat(1024 * 1024));
  assert.deepEqual(await readScriptMetadata(file), bot);
});

test('an invalid bot.json fails the build with a field diagnostic before touching the entry', async t => {
  const { root, file, manifest } = await workspace(t);
  await writeFile(file, 'original');
  for (const [field, value] of Object.entries({
    id: '../bad',
    name: '  ',
    version: 'abc',
    description: '字'.repeat(501),
    author: 12,
    faction: 'other',
    tags: ['a', 'a'],
    apiVersion: '1',
    homepage: 'javascript:alert(1)',
  })) {
    await writeFile(manifest, JSON.stringify({ ...bot, [field]: value }));
    await assert.rejects(embedBotMetadata(root, file), new RegExp(field));
  }
  await writeFile(manifest, '{');
  await assert.rejects(readProjectMetadata(root), /JSON/);
  await writeFile(manifest, ' '.repeat(16 * 1024) + '{}');
  await assert.rejects(readProjectMetadata(root), /16 KiB/);
  assert.equal(await readFile(file, 'utf8'), 'original');
});

test('every official example carries its unique project metadata and includes its SDK', async () => {
  const templates = (await discoverExamples('examples')).map(o => o.id);
  const ids = new Set();
  for (const name of templates) {
    const root = join('examples', name);
    const file = join(root, 'dist/bot.cjs');
    const meta = await readProjectMetadata(root);
    assert.equal(meta.apiVersion, 2, name);
    assert.deepEqual(await readScriptMetadata(file), meta);
    assert.doesNotMatch(await readFile(file, 'utf8'), /require\(["']@ra3-agent\/sdk["']\)/);
    ids.add(meta.id);
  }
  assert.equal(ids.size, templates.length);
});

test('a new nested example and its shared files need no changes to the kit or host', async t => {
  const { root } = await workspace(t);
  const kit = join(root, 'kit');
  const examples = join(root, 'examples');
  for (const id of ['new-bot', 'shared-bot']) {
    const base = join(examples, id);
    await mkdir(join(base, 'src', 'logic'), { recursive: true });
    await writeFile(
      join(base, 'bot.json'),
      JSON.stringify({ ...bot, id, ...(id === 'shared-bot' && { distribution: { builtin: false } }) }),
    );
    await writeFile(join(base, 'src', 'bot.ts'), "export { decide } from './logic/decision';");
    await writeFile(
      join(base, 'src', 'logic', 'decision.ts'),
      id === 'new-bot'
        ? "export { decide } from '../../../shared-bot/src/logic/decision';"
        : 'export const decide=()=>1;',
    );
  }
  const manifest = await packExamples(examples, kit);
  assert.deepEqual(manifest.builtins, ['new-bot']);
  assert.deepEqual(manifest.standalone, ['new-bot']);
  assert.equal(manifest.sources['new-bot'].length, 3);
  const decision = await readFile(join(kit, 'sources/new-bot/logic/decision.ts'), 'utf8');
  assert.equal(decision, "export { decide } from '../_shared/shared-bot/src/logic/decision';");
  await writeFile(join(examples, 'new-bot', 'src', 'bot.ts'), "import '../../../../../outside';");
  await assert.rejects(packExamples(examples, kit), /找不到依赖/);
  await writeFile(join(examples, 'new-bot', 'bot.json'), JSON.stringify({ ...bot, id: 'shared-bot' }));
  await assert.rejects(discoverExamples(examples), /重复/);
});

test('production templates and base prices agree with the EA snapshot used by the site', async () => {
  const { objects } = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const { units } = JSON.parse(await readFile('../contracts/unit-catalog.json', 'utf8'));
  const products = new Set(objects.flatMap(object => object.products ?? []));
  const prices = new Map(
    objects.filter(o => o.category === 'unit' && products.has(o.id)).map(o => [o.template, o.cost]),
  );
  // A single unit page may cover distinct land and naval production templates.
  const expected = new Map();
  for (const unit of units) {
    for (const { form } of unit.production) {
      const entry = unit.forms.find(item => item.id === form);
      assert.ok(entry && Number.isInteger(entry.price), form);
      expected.set(form, entry.price);
    }
  }
  assert.deepEqual(prices, expected);
});

test('attacker ranges and warheads agree with the EA weapon snapshot used by the site', async () => {
  const { objects } = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const { units } = JSON.parse(await readFile('../contracts/unit-catalog.json', 'utf8'));
  const weapons = new Map(units.flatMap(u => u.weapons.map(w => [w.id, w])));
  for (const [kind, mode, id] of [
    ['guardian', 'ground', 'AlliedAntiVehicleVehicleTech1Cannon'],
    ['guardian', 'alternate', 'AlliedAntiVehicleVehicleTech1TargetPainter'],
    ['javelin', 'ground', 'AlliedAntiVehicleInfantryMissileLauncher'],
    ['javelin', 'air', 'AlliedAntiVehicleInfantryMissileLauncher_Aircraft'],
    ['javelin', 'alternate', 'AlliedAntiVehicleInfantryMissileLauncher_RadarLock'],
    ['peacekeeper', 'ground', 'AlliedAntiInfantryInfantryShotgun'],
    ['attack_dog', 'ground', 'AlliedScoutInfantryMaul'],
    ['riptide', 'ground', 'AlliedAntiInfantryVehicleChaingun'],
    ['ifv', 'ground', 'AlliedAntiAirVehicleTech1MissileGroundLauncher'],
    ['ifv', 'air', 'AlliedAntiAirVehicleTech1MissileLauncher'],
    ['vindicator', 'ground', 'AlliedAntiGroundAircraftMissilePodWeapon'],
    ['AlliedFighterAircraft', 'air', 'AlliedFighterAircraftCannon'],
  ]) {
    const entry = objects.find(o => (o.kind ?? o.template) === kind).attack;
    const profile = mode === 'alternate' ? entry.alternate : entry;
    const expected = weapons.get(id);
    const reach = mode === 'air' ? (profile.weaponAir ?? profile.air) : (profile.weaponRange ?? profile.range);
    const damage = mode === 'air' ? (profile.airDamage ?? profile.damage) : profile.damage;
    assert.equal(reach, expected.range, id);
    if (damage !== undefined) assert.equal(damage, expected.damage[0]?.value ?? 0, id);
  }
});

test('unit profiles reject missing units, invalid armor, duplicates and incompatible XML snapshots', async () => {
  const game = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const roster = JSON.parse(await readFile('../contracts/unit-catalog.json', 'utf8'));
  const remaining = roster.units.filter(u => u.template !== 'AlliedMiner');
  assert.throws(() => generate(game, undefined, { ...roster, units: remaining }), /Missing unit profile AlliedMiner/);
  assert.throws(() => generate(game, undefined, { ...roster, sourceRevision: 'older' }), /revisions differ/);
  const forms = roster.units[0].forms;
  forms.push(forms[0]);
  assert.throws(() => generate(game, undefined, roster), /Invalid unit profile/);
  forms.pop();
  forms[0].armors[0].rear = null;
  assert.throws(() => generate(game, undefined, roster), /Incomplete unit profile/);
});

test('weapon snapshot covers the EA roster and rejects missing mounts and modifier drift', async () => {
  const data = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const snapshot = JSON.parse(await readFile('../contracts/weapon-catalog.json', 'utf8'));
  const { units, sourceRevision } = JSON.parse(await readFile('../contracts/unit-catalog.json', 'utf8'));
  assert.equal(snapshot.sourceRevision, sourceRevision);
  for (const form of units.flatMap(u => u.forms)) {
    assert.equal(snapshot.loadouts[form.id]?.path, form.path, form.id);
  }
  for (const [name, weapon] of Object.entries(snapshot.weapons)) {
    assert.ok(weapon.range >= weapon.minRange && weapon.minRange >= 0, name);
    for (const [lo, hi] of Object.values(weapon.timings)) assert.ok(0 <= lo && lo <= hi, name);
    for (const [i, f] of (weapon.filters ?? []).entries()) assert.ok(f.parent === undefined || f.parent < i, name);
    for (const part of [...weapon.damage, ...(weapon.modifiers ?? [])]) {
      assert.ok(part.filter === undefined || weapon.filters[part.filter], name);
      if (part.source) assert.ok(snapshot.weapons[part.source], part.source);
      if (part.id) assert.ok(snapshot.modifiers[part.id], part.id);
    }
  }
  const bad = structuredClone(snapshot);
  delete bad.weapons.JapanBaseDefenseGunAir;
  assert.throws(() => generate(data, bad), /Unknown weapon JapanBaseDefenseGunAir/);
  const missing = structuredClone(snapshot);
  delete missing.loadouts.SovietMiner;
  assert.throws(() => generate(data, missing), /Missing weapon loadout SovietMiner/);
  snapshot.modifiers.Unit_Heroic.range = 5;
  assert.throws(() => generate(data, snapshot), /Order modifiers differ/);
});

test('catalog generation checks alternate weapons and heroic multipliers', async () => {
  const data = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const javelin = data.objects.find(o => o.kind === 'javelin');
  assert.throws(() => generate({ ...data, veterancy: { ...data.veterancy, heroicRange: -1 } }), /Invalid veterancy/);
  javelin.attack.alternate.minimumRange = 251;
  assert.throws(() => generate(data), /Invalid attack limits/);
  delete javelin.attack.alternate;
  assert.throws(() => generate(data), /Invalid attack limits/);
});

test('catalog generation rejects duplicate IDs and missing products', async () => {
  const data = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  assert.throws(() => generate({ ...data, objects: [...data.objects, data.objects[0]] }), /repeated/);
  const missing = structuredClone(data);
  missing.objects.find(o => o.requires).requires.push('0xFF00FF00');
  assert.throws(() => generate(missing), /Invalid prerequisite/);
  const protocol = structuredClone(data);
  protocol.protocols[0].id = protocol.objects[0].id;
  assert.throws(() => generate(protocol), /repeated/);
  data.objects.find(o => o.products).products.push('0xFFFFFFFF');
  assert.throws(() => generate(data), /Invalid product/);
});

test('runtime validation rejects malformed identities and aliases before building indexes', async () => {
  const pack = generate(JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8')));
  const { objects, units, protocols } = pack.data;
  for (const id of ['0x00000000', [objects[0].id], 123, '0xdeadbeef']) {
    const changed = [{ ...objects[0], id }, ...objects.slice(1)];
    assert.throws(
      () => validateCatalog({ ...pack, data: { ...pack.data, objects: changed } }),
      /Invalid or repeated ID/,
    );
  }
  const reject = (data, error) =>
    assert.throws(() => validateCatalog({ ...pack, data: { ...pack.data, ...data } }), error);
  reject({ objects: 'invalid' }, /Invalid catalog version or data/);
  reject({ objects: [{ ...objects[0], demo: objects[1].id }, ...objects.slice(1)] }, /Ambiguous identifier/);
  reject({ units: [{ ...units[0], english: '0x00000000' }, ...units.slice(1)] }, /Invalid unit profile alias/);
  reject({ protocols: [{ ...protocols[0], active: 'false' }, ...protocols.slice(1)] }, /Invalid protocol/);
});

test('runtime validation checks weapon arrays, effect references and unit mechanics before queries', async () => {
  const pack = generate(JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8')));
  const reject = (change, error) => {
    const input = structuredClone(pack);
    change(input.data);
    assert.throws(() => validateCatalog(input), error);
  };
  const cannon = data => data.weaponCatalog.weapons.AlliedAntiVehicleVehicleTech1Cannon;
  reject(data => delete cannon(data).damage, /Invalid weapon AlliedAntiVehicleVehicleTech1Cannon/);
  reject(data => (cannon(data).damage[0].source = 'missing'), /Invalid weapon/);
  reject(data => (cannon(data).damage[0].filter = 999), /Invalid weapon/);
  reject(data => (cannon(data).modifiers = [{ id: 'missing' }]), /Invalid weapon/);
  reject(data => (cannon(data).range = '150'), /Invalid weapon/);
  reject(data => (cannon(data).timings = { reload: [5, 1] }), /Invalid weapon/);
  reject(data => (data.weaponCatalog.loadouts.AlliedMiner.slots = {}), /Invalid weapon loadout/);
  reject(data => (data.units[0].crusher.conditions = null), /Incomplete unit profile/);
  reject(data => (data.units[0].geometry = 'invalid'), /Incomplete unit profile/);
  reject(data => (data.units[0].speeds[0].surfaces = 1), /Incomplete unit profile/);
});

test('catalog generation rejects unsupported yard deployment and an air-only unit with no air limit', async () => {
  const data = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const fighter = data.objects.find(o => o.attack?.airOnly);
  fighter.deploysYard = true;
  assert.throws(() => generate(data), /Invalid yard deployment/);
  delete fighter.deploysYard;
  fighter.attack.air = null;
  assert.throws(() => generate(data), /Invalid attack limits/);
});

test('catalog maps every Imperial core to its own building and distinguishes MCVs from outpost vehicles', async () => {
  const data = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const byTemplate = new Map(data.objects.map(o => [o.template, o]));
  const yard = byTemplate.get('JapanConstructionYard');
  const cores = data.objects.filter(o => o.template.endsWith('Egg') && o.faction === 'japan');
  assert.equal(cores.length, 10);
  for (const core of cores) {
    assert.ok(yard.products.includes(core.id));
    const building = byTemplate.get(core.template.slice(0, -3));
    assert.equal(core.deploysInto, building.id);
    assert.equal(building.category, 'building');
    assert.ok(!yard.products.includes(building.id));
    assert.ok(!core.deploysYard);
  }
  assert.equal(byTemplate.get('JapanNavalYard').water, true);
  for (const suffix of ['', '_Naval']) {
    for (const faction of ['Allied', 'Soviet', 'Japan']) {
      const mcv = byTemplate.get(faction + 'MCV' + suffix);
      assert.equal(mcv.deploysYard, true);
      assert.equal(mcv.deploysInto, undefined);
    }
    for (const template of ['AlliedMiner', 'SovietSurveyor']) {
      const vehicle = byTemplate.get(template + suffix);
      assert.ok(!vehicle.deploysYard && !vehicle.deploysInto);
      assert.ok(vehicle.abilities.some(a => a.id === 'deploy' && a.target === 'position'));
    }
  }
  const pack = generate(data);
  const types = catalogTypes(pack.data);
  assert.doesNotMatch(types, /export const|0x04F32965/);
  assert.match(types, /export type TrainableKind/);
  const source = JSON.stringify(pack);
  assert.match(source, /"deploysInto":"0x04F32965"/);
  assert.doesNotMatch(source, /0xCD754906/);
});

test('catalog rejects ambiguous, noncanonical or incompatible core deployments', async () => {
  const data = JSON.parse(await readFile('../contracts/game-catalog.json', 'utf8'));
  const core = data.objects.find(o => o.template === 'JapanRefineryEgg');
  const building = data.objects.find(o => o.id === core.deploysInto);
  for (const change of [
    { deploysInto: '0xFFFFFFFF' },
    { deploysInto: core.id },
    { deploysInto: building.variants[0] },
    { deploysInto: data.objects.find(o => o.template === 'SovietRefinery').id },
    { deploysInto: data.objects.find(o => o.template === 'JapanConstructionYard').id },
    { deploysYard: true },
    { abilities: [] },
    { abilities: [{ ...core.abilities[0], target: 'none' }] },
  ]) {
    const objects = data.objects.map(o => (o === core ? { ...core, ...change } : o));
    assert.throws(() => generate({ ...data, objects }), /Invalid deployment target/);
  }
});

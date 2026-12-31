import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalog, coreFor, gameCatalog, gameObject, unitProfile, weaponLoadout } from '@ra3-agent/sdk';

test('definitions and weapon lookups are typed views of the same immutable data', () => {
  assert.equal(catalog.unit('guardian'), gameObject('guardian'));
  assert.equal(catalog.unit('war_factory'), undefined);
  assert.equal(catalog.building('war_factory'), gameObject('war_factory'));
  assert.equal(catalog.building('guardian'), undefined);
  const id = catalog.weaponLoadout('guardian')!.slots[0].weapon;
  assert.equal(catalog.weapon(id), gameCatalog.weaponCatalog.weapons[id]);
  assert.ok(Object.isFrozen(catalog.weapon(id)!.damage));
  assert.equal(catalog.modifier('Unit_Heroic'), gameCatalog.weaponCatalog.modifiers.Unit_Heroic);
  assert.equal(catalog.modifier('__proto__'), undefined);
  assert.equal(catalog.weapon('toString'), undefined);
});

test('catalog resolves each production edge in both directions and preserves producer order and variants', () => {
  assert.ok(Object.isFrozen(catalog));
  for (const producer of gameCatalog.objects) {
    const options = catalog.productsFor(producer.id);
    assert.ok(Object.isFrozen(options));
    assert.deepEqual(
      options.map(item => item.id),
      producer.products ?? [],
    );
    assert.equal(catalog.productsFor(producer.template), options);
    for (const variant of producer.variants ?? []) {
      assert.equal(catalog.productsFor(variant), options);
      assert.equal(catalog.isBuilder(variant), catalog.isBuilder(producer.id));
      assert.equal(catalog.structureKind(variant), catalog.structureKind(producer.id));
    }
    for (const product of options) {
      assert.ok(producer.category === 'building');
      const factories = catalog.producersFor(product.id);
      assert.ok(Object.isFrozen(factories));
      assert.ok(factories.includes(producer));
      assert.ok(catalog.producersFor(product.kind).includes(producer));
      assert.equal(gameObject(product.id), product);
    }
  }
  assert.deepEqual(catalog.productsFor('unknown'), []);
  assert.deepEqual(catalog.producersFor('unknown'), []);
});

test('shared trainable kinds resolve all producers, exact IDs and templates retain the individual product', () => {
  const ground = gameObject('AlliedAntiInfantryVehicle_Ground')!;
  const naval = gameObject('AlliedAntiInfantryVehicle')!;
  const factory = gameObject('war_factory')!;
  const shipyard = gameObject('AlliedNavalYard')!;
  assert.deepEqual(catalog.producersFor('riptide'), [factory, shipyard]);
  assert.deepEqual(catalog.producersFor(ground.template), [factory]);
  assert.deepEqual(catalog.producersFor(naval.id), [shipyard]);
  const forms = catalog.formsFor('riptide');
  assert.ok(Object.isFrozen(forms));
  assert.equal(catalog.formsFor(ground.id), forms);
  assert.equal(catalog.formsFor(naval.name), forms);
  assert.deepEqual(forms, [unitProfile(naval.id), unitProfile(ground.id)]);
  assert.equal(catalog.weaponLoadout(ground.id), weaponLoadout(ground.template));
  assert.equal(catalog.formsFor('AlliedAttackDrone')[0], unitProfile('AlliedAttackDrone'));
  assert.deepEqual(catalog.formsFor('unknown'), []);
});

test('the index distinguishes Bridge type IDs from generic lookup aliases and resolves cores and protocols', () => {
  assert.equal(catalog.trainableKind('Peacekeeper'), 'peacekeeper');
  assert.equal(catalog.infantryKind('Peacekeeper'), 'peacekeeper');
  assert.equal(catalog.trainableKind('guardian'), undefined);
  assert.equal(catalog.vehicleKind(gameObject('guardian')!.id), 'guardian');
  assert.equal(catalog.isBuilder(gameObject('SovietCrane')!.id), true);
  assert.equal(catalog.isConstructionYard(gameObject('SovietCrane')!.id), false);
  for (const core of gameCatalog.objects.filter(o => o.deploysInto)) {
    const building = gameObject(core.deploysInto)!;
    for (const key of [building.id, building.template, ...(building.variants ?? [])]) {
      assert.equal(catalog.coreForBuilding(key), core);
      assert.equal(coreFor(key)?.id, core.id);
    }
  }
  assert.equal(catalog.coreForBuilding('guardian'), undefined);
  for (const protocol of gameCatalog.protocols) assert.equal(catalog.protocol(Number(protocol.id)), protocol);
  assert.equal(catalog.protocol(-1), undefined);
});

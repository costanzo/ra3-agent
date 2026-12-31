import type { BuildingDefinition, CatalogData, GameObjectDefinition, UnitDefinition } from './catalog';
import type { Structure, TrainableKind, UnitKind, VehicleKind } from './index';
import type { UnitProfile } from './unit-profile';

const empty: readonly never[] = Object.freeze([]);

function addToGroup<T>(groups: Map<string, T[]>, key: string, item: T) {
  const group = groups.get(key);
  if (!group) groups.set(key, [item]);
  else if (!group.includes(item)) group.push(item);
}

/** Index one validated, immutable catalog. No mutable collection escapes the closure. */
export function createCatalogIndex({ objects, units, protocols, weaponCatalog }: CatalogData) {
  const byKey = new Map<string, UnitDefinition | BuildingDefinition>();
  const profiles = new Map<string, UnitProfile>();
  const families = new Map<string, UnitProfile[]>();
  const protocolsById = new Map(protocols.map(protocol => [Number(protocol.id), protocol]));
  const products = new Map<string, readonly GameObjectDefinition[]>();
  const producers = new Map<string, BuildingDefinition[]>();
  const cores = new Map<string, UnitDefinition>();
  const trained = new Set<string>();
  const built = new Set<string>();

  // Bridge IDs use a narrower set of aliases than public name and template queries.
  const infantry = new Map<string, UnitKind>();
  const vehicles = new Map<string, VehicleKind>();
  const trainable = new Map<string, TrainableKind>();
  const structures = new Map<string, Structure>();
  const yards = new Set<string>();
  const builders = new Set<string>();
  const productIds = new Set(objects.flatMap(item => item.products ?? []));
  for (const entry of objects) {
    const { id, template, kind, demo, variants = [] } = entry;
    const ids = [id, ...variants];
    for (const key of [...ids, template, kind, demo]) if (key && !byKey.has(key)) byKey.set(key, entry);
    if (entry.yard) for (const key of [...ids, template, demo]) if (key) yards.add(key);
    if (entry.category === 'unit' && entry.deploysInto && !cores.has(entry.deploysInto))
      cores.set(entry.deploysInto, entry);
    if (entry.control === 'infantry') {
      infantry.set(id, kind as UnitKind);
      if (demo) infantry.set(demo, kind as UnitKind);
    }
    if (entry.control === 'vehicle') vehicles.set(id, kind as VehicleKind);
    if (!productIds.has(id)) continue;
    if (entry.category === 'unit') {
      trained.add(kind);
      trainable.set(id, kind as TrainableKind);
      if (demo) trainable.set(demo, kind as TrainableKind);
    } else {
      built.add(kind);
      for (const key of ids) structures.set(key, kind as Structure);
    }
  }

  for (const producer of objects) {
    if (producer.category !== 'building' || !producer.products?.length) continue;
    const options = producer.products.map(id => byKey.get(id)!);
    products.set(producer.id, Object.freeze(options));
    for (const product of options) {
      addToGroup(producers, product.id, producer);
      addToGroup(producers, product.kind, producer);
    }
    if (options.some(product => product.category === 'building')) {
      for (const id of [producer.id, ...(producer.variants ?? [])]) builders.add(id);
    }
  }
  for (const list of producers.values()) Object.freeze(list);

  // Display names resolve to the family base, while exact IDs retain their form.
  for (const profile of units) {
    profiles.set(profile.template, profile);
    addToGroup(families, profile.family, profile);
    if (profile.template !== profile.family) continue;
    const definition = byKey.get(profile.template);
    for (const alias of [profile.name, profile.english]) {
      profiles.set(alias, profile);
      if (definition && !byKey.has(alias)) byKey.set(alias, definition);
    }
  }
  for (const forms of families.values()) Object.freeze(forms);

  function gameObject(type: string | undefined) {
    return type === undefined ? undefined : byKey.get(type);
  }

  /** Static data for one exact template. Includes non-trainable and spawned forms. */
  function unitProfile(unit: string | { readonly typeId?: string; readonly kind?: string } | undefined) {
    const key = typeof unit === 'string' ? unit : (unit?.typeId ?? unit?.kind);
    return key === undefined ? undefined : profiles.get(byKey.get(key)?.template ?? key);
  }

  /** An empty slots array is distinct from an unknown or unmapped template. */
  function weaponLoadout(type: string | undefined) {
    const name = gameObject(type)?.template ?? unitProfile(type)?.template ?? type;
    if (name && Object.hasOwn(weaponCatalog.loadouts, name)) return weaponCatalog.loadouts[name];
  }

  return Object.freeze({
    gameObject,
    unitProfile,
    weaponLoadout,
    unit(type: string) {
      const entry = gameObject(type);
      return entry?.category === 'unit' ? entry : undefined;
    },
    building(type: string) {
      const entry = gameObject(type);
      return entry?.category === 'building' ? entry : undefined;
    },
    weapon(id: string) {
      if (Object.hasOwn(weaponCatalog.weapons, id)) return weaponCatalog.weapons[id];
    },
    modifier(id: string) {
      if (Object.hasOwn(weaponCatalog.modifiers, id)) return weaponCatalog.modifiers[id];
    },
    protocol: (id: number) => protocolsById.get(id),
    formsFor(type: string): readonly UnitProfile[] {
      const profile = unitProfile(type);
      return (profile && families.get(profile.family)) ?? empty;
    },
    /** Static options in producer order. Availability is read from the current frame. */
    productsFor(type: string): readonly GameObjectDefinition[] {
      const producer = gameObject(type);
      return (producer && products.get(producer.id)) ?? empty;
    },
    /** A shared kind such as riptide matches both producers. A template or ID matches its exact product. */
    producersFor(type: string): readonly BuildingDefinition[] {
      const product = gameObject(type);
      return (product && producers.get(type === product.kind ? type : product.id)) ?? empty;
    },
    coreForBuilding(type: string) {
      const building = gameObject(type);
      return building && cores.get(building.id);
    },
    isTrainableKind(value: unknown): value is TrainableKind {
      return typeof value === 'string' && trained.has(value);
    },
    isStructure(value: unknown): value is Structure {
      return typeof value === 'string' && built.has(value);
    },
    productName: (type: string) => gameObject(type)?.name ?? type,
    queryType(typeId: string | undefined) {
      if (typeId && yards.has(typeId)) return 'construction_yard';
      return gameObject(typeId)?.kind ?? typeId;
    },
    infantryKind: (typeId: string) => infantry.get(typeId),
    vehicleKind: (typeId: string) => vehicles.get(typeId),
    trainableKind: (typeId: string) => trainable.get(typeId),
    structureKind: (typeId: string) => structures.get(typeId),
    isBuilder: (typeId: string) => builders.has(typeId),
    isConstructionYard: (typeId: string) => yards.has(typeId),
  });
}

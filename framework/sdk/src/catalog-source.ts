import bundled from './generated/default.catalog.json';
import type { CatalogData, CatalogPack } from './catalog';
import { validateCatalog } from './catalog-validation';

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function packaged(): CatalogPack {
  // Bundles use the text loader. Node also supports loading the JSON resource directly.
  const input: unknown = typeof bundled === 'string' ? JSON.parse(bundled) : bundled;
  validateCatalog(input);
  return input;
}

// An offline archive may change prices, balance and relations, but cannot change the SDK's type vocabulary.
function vocabulary(data: CatalogData) {
  const products = new Set(data.objects.flatMap(o => o.products ?? []));
  return JSON.stringify([
    data.units.map(u => u.template).sort(),
    data.objects.map(o => [o.id, o.category, o.kind, o.template, o.control, products.has(o.id)]).sort(),
    data.protocols
      .filter(p => p.opening)
      .map(p => [p.opening, p.id])
      .sort(),
  ]);
}

let active: CatalogPack | undefined;

/** Internal startup hook for the offline runner. Never replace indexes after SDK initialization. */
export function selectReplayCatalog(input: unknown) {
  if (active) throw new Error('Catalog already initialized');
  validateCatalog(input);
  if (vocabulary(input.data) !== vocabulary(packaged().data))
    throw new Error('目录中的单位、建筑或协议与本版 SDK 类型不兼容');
  active = freeze(input);
}

export function readCatalog(): CatalogPack {
  return (active ??= freeze(packaged()));
}

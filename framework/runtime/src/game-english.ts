import { gameObject, unitProfile } from '../../sdk/src/catalog';
import english from '../../../game-data/localization/en-US.json';
import chinese from '../../../game-data/localization/zh-CN.json';

function translated(names: Readonly<Record<string, string>>, key: string) {
  return Object.hasOwn(names, key) ? names[key] : undefined;
}

// Resolve aliases and alternate forms through the active SDK catalog, including replay data.
export function englishObject(type: string | undefined) {
  const obj = gameObject(type);
  return unitProfile(type)?.english ?? (obj && translated(english.objects, obj.template));
}

export function englishProtocol(id: string) {
  return translated(english.protocols, id);
}

// Bridge observations can carry localized labels without a template or protocol ID.
export const gameTerms: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(chinese.terms).map(([key, label]) => [label, english.terms[key as keyof typeof english.terms]]),
);

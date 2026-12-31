import { createInstance } from 'i18next';
import type { Language } from './languages';
import { messages as zh } from './zh-CN';
import { messages as en } from './en-US';

export const dictionaries = { 'zh-CN': zh, 'en-US': en } satisfies Record<Language, Record<string, string>>;
export const i18n = createInstance();
void i18n.init({
  lng: 'zh-CN',
  fallbackLng: 'en-US',
  load: 'currentOnly',
  initAsync: false,
  keySeparator: false,
  nsSeparator: false,
  interpolation: { escapeValue: false, skipOnVariables: true },
  resources: Object.fromEntries(Object.entries(dictionaries).map(([code, translation]) => [code, { translation }])),
});

export function locale(): Language {
  return i18n.language as Language;
}
export type MessageKey = keyof typeof en | 'native.recycleClips';
export function tr(key: MessageKey, values?: Record<string, string | number | undefined>): string {
  return i18n.t(key, values ?? {});
}

// Resolve static label tables at access time so module initialization never pins a language.
export function translatedLabels<T extends Record<string, MessageKey>>(keys: T) {
  const result = Object.create(null);
  for (const [name, key] of Object.entries(keys))
    Object.defineProperty(result, name, { enumerable: true, get: () => tr(key) });
  return result as { readonly [K in keyof T]: string };
}

export function numberFormat(options?: Intl.NumberFormatOptions) {
  return localizedFormat(code => new Intl.NumberFormat(code, options));
}
export function timeFormat(options: Intl.DateTimeFormatOptions) {
  return localizedFormat(code => new Intl.DateTimeFormat(code, options));
}
function localizedFormat<T extends Intl.DateTimeFormat | Intl.NumberFormat>(create: (code: Language) => T) {
  const cache = new Map<Language, T>();
  return {
    get format(): T['format'] {
      const code = locale();
      if (!cache.has(code)) cache.set(code, create(code));
      return cache.get(code)!.format;
    },
  };
}

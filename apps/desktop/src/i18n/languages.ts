export const languages = {
  'zh-CN': { name: '简体中文', language: 'zh' },
  'en-US': { name: 'English', language: 'en' },
} as const;

export type Language = keyof typeof languages;
export type Preference = Language | 'system';
export type LanguageState = { preference: Preference; system: Language; locale: Language };

export function isPreference(value: unknown): value is Preference {
  return typeof value === 'string' && (value === 'system' || Object.hasOwn(languages, value));
}

export function resolveLanguage(value: unknown, preferred: readonly string[]): LanguageState {
  const preference = isPreference(value) ? value : 'system';
  const available = Object.keys(languages) as Language[];
  let system: Language = 'en-US';
  for (const tag of preferred) {
    const canonical = tag.toLowerCase().replaceAll('_', '-');
    const match =
      available.find(code => code.toLowerCase() === canonical) ??
      available.find(code => languages[code].language === canonical.split('-')[0]);
    if (match) {
      system = match;
      break;
    }
  }
  return { preference, system, locale: preference === 'system' ? system : preference };
}

export const languageChannels = { read: 'language:read', save: 'language:save' } as const;

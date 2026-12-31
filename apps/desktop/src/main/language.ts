import { ConfigFile } from './config-file';
import { isPreference, resolveLanguage, type LanguageState } from '../i18n/languages';

export class LanguageSettings {
  private file: ConfigFile;
  private settings: Record<string, unknown> = {};
  private saving = false;
  private current: LanguageState;

  constructor(
    path: string,
    private readonly system: () => string[],
  ) {
    this.file = new ConfigFile(path);
    this.current = resolveLanguage('system', system());
  }

  get state() {
    return this.current;
  }

  async load() {
    this.settings =
      (await this.file.read(text => {
        const settings = JSON.parse(text);
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error();
        return settings;
      })) ?? {};
    this.current = resolveLanguage(this.settings.uiLanguage, this.system());
    return this.state;
  }

  async save(value: unknown) {
    if (!isPreference(value) || this.saving) throw new Error('Invalid language request');
    const next = resolveLanguage(value, this.system());
    const settings = { ...this.settings, uiLanguage: value };
    this.saving = true;
    try {
      await this.file.write(JSON.stringify(settings, null, 2) + '\n');
      this.settings = settings;
      this.current = next;
      return next;
    } finally {
      this.saving = false;
    }
  }
}

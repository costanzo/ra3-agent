import { useState } from 'react';
import { i18n, tr } from '../../i18n';
import { isPreference, languages, type LanguageState } from '../../i18n/languages';

export function LanguagePicker({
  language,
  onChange,
}: {
  language: LanguageState;
  onChange: (value: LanguageState) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  async function select(value: string) {
    if (saving || !isPreference(value)) return;
    setSaving(true);
    setError(false);
    try {
      const state = await window.ra3.setLanguage(value);
      document.documentElement.lang = state.locale;
      await i18n.changeLanguage(state.locale);
      onChange(state);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div className="setting-row language-setting">
        <label htmlFor="ui-language">
          <strong>{tr('settings.language')}</strong>
        </label>
        <select
          id="ui-language"
          value={language.preference}
          aria-busy={saving}
          onChange={e => void select(e.currentTarget.value)}
        >
          <option value="system">{tr('settings.followSystem', { language: languages[language.system].name })}</option>
          {Object.entries(languages).map(([code, { name }]) => (
            <option key={code} value={code} lang={code}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {error && <p role="alert">{tr('settings.saveFailed')}</p>}
    </>
  );
}

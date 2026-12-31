import { LanguagePicker } from './language-picker';
import type { LanguageState } from '../../i18n/languages';
import { tr } from '../../i18n';
import { useState, type ReactNode } from 'react';
import { ArrowRight, Play, Radio } from 'lucide-react';
import type { Feed } from '../../feed';
import { battleStatus, botName, canTakeControl, type Battle } from '@/lib/use-battle';
import { BackgroundSound } from './background-sound';
import { AdvisorSettings } from './advisor';
import type { GameDockControls } from '@/lib/use-game-dock';

declare const __DESKTOP_VERSION__: string;

type Props = { battle: Battle; feed: Feed };
const autoControlKey = 'desktop-auto-control';
const autoRecordKey = 'desktop-auto-record';

function guidance(feed: Feed, autoControl: boolean) {
  if (feed.connection !== 'connected') return tr('setup.waitingForTheMatchToResume');
  if (feed.status.buildSupport === 'unsupported') return tr('setup.useSteamTheUltimateCollection1');
  if (feed.status.source === 'demo') return tr('setup.theNextDemoMatchWillStart');
  switch (feed.status.gamePhase) {
    case 'waiting_for_game':
      return tr('setup.launchRedAlert3AndStart');
    case 'unknown':
      return tr('setup.gameDetectedCheckingMatchStatus');
    case 'menu':
      return tr('setup.startASinglePlayerSkirmishIn');
    case 'loading':
      return autoControl ? tr('setup.theBotWillTakeControlWhen') : tr('setup.theBotWillObserveWhenThe');
    case 'in_match':
      return tr('setup.autoControlLetsTheBotSpend');
  }
}

export function BattleBar({
  battle,
  feed,
  back,
  setup,
  children,
}: Props & { back?: () => void; setup?: () => void; children?: ReactNode }) {
  const { active, agent, changingMode, changeMode, busy, request, pending } = battle;
  if (!active && !back && !setup) return null;
  const controlling = !!active && agent?.mode === 'control';
  const observing = !!active && agent?.mode === 'observe';
  const label = active ? botName(active) : tr('common.manualPlay');
  const ready = canTakeControl(feed, agent);
  return (
    <section className="battle-bar" aria-label={tr('setup.currentControl')}>
      <strong title={label}>{label}</strong>
      <span
        role="status"
        data-live={controlling && ready}
        data-warning={!!agent?.bot?.error || agent?.reason === 'stale'}
      >
        <Radio size={15} />
        {battleStatus(feed, agent)}
      </span>
      {children}
      <div className="agent-actions">
        {controlling && (
          <button
            className="agent-button"
            data-tone="primary"
            disabled={changingMode}
            onClick={() => void changeMode('paused')}
          >
            {tr('common.pause')}
          </button>
        )}
        {active && !observing && agent?.canObserve && (
          <button className="agent-button" disabled={busy} onClick={() => void changeMode('observe')}>
            {tr('common.observeOnly')}
          </button>
        )}
        {active && !controlling && agent?.matchId && (
          <button
            className="agent-button"
            data-tone="primary"
            title={tr('setup.allowSpendingCreditsAndCommandingUnits')}
            disabled={busy || !ready}
            onClick={() => void changeMode('control')}
          >
            {tr('setup.enableAutoControl')}
          </button>
        )}
        {observing && (
          <button className="agent-button" disabled={changingMode} onClick={() => void changeMode('paused')}>
            {tr('common.pause')}
          </button>
        )}
        {active && (
          <button
            className="agent-button"
            disabled={pending === 'switch-mode'}
            onClick={() => void request({ type: 'stop' })}
          >
            {tr('setup.stopBot')}
          </button>
        )}
        {setup && !active && (
          <button className="agent-button" onClick={setup}>
            {tr('common.selectBot')}
          </button>
        )}
        {setup && <EndDemo battle={battle} />}
        {back && (
          <button className="bot-text-button" onClick={back}>
            {tr('common.backToMatch')} <ArrowRight size={15} />
          </button>
        )}
      </div>
    </section>
  );
}

function EndDemo({ battle }: { battle: Battle }) {
  if (!battle.library?.nativeAvailable || battle.library.ownedLauncher !== 'demo') return null;
  return (
    <button
      className="agent-button"
      disabled={!battle.canSwitchMode}
      title={tr('setup.stopTheBotAndReturnTo')}
      onClick={() => void battle.setDemoMode(false)}
    >
      {battle.pending === 'switch-mode' ? tr('setup.ending') : tr('setup.endDemo')}
    </button>
  );
}

export function BattleSetup({
  battle,
  feed,
  inMatch,
  manage,
  resume,
  settings,
}: Props & { inMatch: boolean; manage: () => void; resume: () => void; settings: () => void }) {
  const { library, selected, active, busy, request, pending, launchMode: mode } = battle;
  const [autoControl, setAutoControl] = useState(() => localStorage.getItem(autoControlKey) !== 'false');
  const [autoRecord, setAutoRecord] = useState(() => localStorage.getItem(autoRecordKey) === 'true');
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const building = selected && library?.work[selected.id]?.phase === 'building';
  if (active) {
    if (inMatch)
      return (
        <section className="setup waiting">
          <h2>{botName(active)}</h2>
          <p>{battleStatus(feed, battle.agent)}</p>
          <button className="agent-button prepare" data-tone="primary" onClick={resume}>
            {tr('setup.resumeMatch')}
          </button>
        </section>
      );
    return (
      <section className="setup waiting">
        <h1>{battleStatus(feed, battle.agent)}</h1>
        <p>{library?.connectionError ?? guidance(feed, !!library?.autoControl)}</p>
        <EndDemo battle={battle} />
      </section>
    );
  }
  const startLabel = inMatch
    ? autoControl
      ? tr('setup.startAutoControl')
      : tr('setup.startObserving')
    : tr('setup.prepareMatch');
  return (
    <section className="setup" aria-label={tr('setup.botMatch')}>
      <div className="setup-fields">
        <div className="setup-choice">
          <div className="field-title">
            <label htmlFor="battle-bot">{tr('common.selectBot')}</label>
            {!inMatch && (
              <button className="bot-text-button" onClick={manage}>
                {tr('setup.manageBots')}
              </button>
            )}
          </div>
          <select
            id="battle-bot"
            disabled={busy || !library}
            value={selected?.id ?? ''}
            onChange={event => void request({ type: 'select', id: event.target.value })}
          >
            {!selected && <option value="">{tr('setup.loadingBots')}</option>}
            {library?.items.map(item => (
              <option key={item.id} value={item.id}>
                {botName(item)}
              </option>
            ))}
          </select>
        </div>
        {selected && selected.kind !== 'example' && (
          <p className="trust-note">
            {selected.kind === 'project' ? tr('setup.trustProject') : tr('setup.trustScript')} {selected.path}
          </p>
        )}
        <div className="setup-options">
          <label className="setup-auto-control" title={tr('setup.allowTheBotToSpendCredits')}>
            <input
              type="checkbox"
              checked={autoControl}
              disabled={busy || !library}
              onChange={event => {
                const enabled = event.target.checked;
                localStorage.setItem(autoControlKey, String(enabled));
                setAutoControl(enabled);
              }}
            />
            {inMatch ? tr('setup.takeControlOnStart') : tr('setup.autoControlAtMatchStart')}
          </label>
          <label className="setup-auto-record" title={tr('setup.saveBotDecisionsForReplayIn')}>
            <input
              type="checkbox"
              checked={autoRecord}
              disabled={busy || !library}
              onChange={event => {
                const enabled = event.target.checked;
                localStorage.setItem(autoRecordKey, String(enabled));
                setAutoRecord(enabled);
              }}
            />
            {inMatch ? tr('setup.recordOnStart') : tr('setup.recordAtMatchStart')}
          </label>
        </div>
        <button
          type="button"
          className="agent-button prepare"
          data-tone="primary"
          disabled={busy || library?.switchingMode || !selected || !status || status.buildSupport === 'unsupported'}
          onClick={async () => {
            if (!selected) return;
            const result = await request({ type: 'prepare', mode, id: selected.id, autoControl, autoRecord });
            if (result.ok && inMatch) resume();
          }}
        >
          <Play size={16} />
          {building ? tr('setup.building') : pending === 'prepare' ? tr('setup.loading') : startLabel}
        </button>
      </div>
      {!inMatch && (
        <div className="setup-footer">
          <p role="status">
            {!status
              ? (library?.connectionError ?? tr('common.preparingMatch'))
              : mode === 'demo'
                ? tr('setup.demoModeIsOnNoGame')
                : guidance(feed, autoControl)}
          </p>
          {mode === 'demo' && library?.nativeAvailable && (
            <button className="bot-text-button" onClick={settings}>
              {tr('setup.changeSettings')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function Settings({
  feed,
  battle,
  theme,
  language,
  onLanguage,
  setTheme,
  dock,
}: Props & {
  language: LanguageState;
  onLanguage: (next: LanguageState) => void;
  theme: string;
  setTheme: (value: string) => void;
  dock: GameDockControls;
}) {
  const tabs = {
    game: tr('settings.game'),
    advisor: tr('common.battleAdvisor'),
    appearance: tr('settings.appearance'),
    about: tr('settings.about'),
  };
  const [tab, setTab] = useState<keyof typeof tabs>('game');
  const [diagnosticMessage, setDiagnosticMessage] = useState('');
  const [diagnosticBusy, setDiagnosticBusy] = useState(false);
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const sound = feed.connection === 'connected' ? feed.sound : null;
  const { library, launchMode, canSwitchMode, setDemoMode } = battle;
  const demo = launchMode === 'demo';
  async function diagnostic(action: 'export' | 'open') {
    setDiagnosticMessage('');
    setDiagnosticBusy(true);
    try {
      const reply = await window.ra3.matchDiagnostics(action);
      if (!reply.ok) setDiagnosticMessage(reply.reason);
      else if (reply.file) setDiagnosticMessage(tr('settings.reportSavedTo') + ' ' + reply.file);
    } catch {
      setDiagnosticMessage(tr('settings.diagnosticsFailed'));
    } finally {
      setDiagnosticBusy(false);
    }
  }

  return (
    <>
      <h1>{tr('common.settings')}</h1>
      <div className="settings-layout">
        <nav aria-label={tr('settings.settingsNavigation')}>
          {(Object.keys(tabs) as (keyof typeof tabs)[]).map(key => (
            <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>
              {tabs[key]}
            </button>
          ))}
        </nav>
        <section className="settings">
          <section hidden={tab !== 'game'}>
            <h2>{tabs.game}</h2>
            {library?.nativeAvailable && (
              <div className="setting-row">
                <div>
                  <strong id="dock-label">{tr('common.dockGameWindow')}</strong>
                  <p id="dock-help">{tr('settings.keepTheGameInTheUpper')}</p>
                </div>
                <button
                  className="setting-switch dock-setting"
                  type="button"
                  role="switch"
                  aria-labelledby="dock-label"
                  aria-describedby="dock-help"
                  aria-checked={dock.enabled}
                  onClick={() => dock.toggle(!dock.enabled)}
                />
              </div>
            )}
            <div className="setting-row">
              <div>
                <strong id="demo-label">{tr('settings.demoMode')}</strong>
                <p id="demo-help">
                  {library?.nativeAvailable === false
                    ? tr('settings.onlyDemoModeIsAvailableOn')
                    : battle.pending === 'switch-mode'
                      ? tr('settings.switchingModes')
                      : battle.external
                        ? tr('common.anotherApplicationIsHostingThisMatch')
                        : battle.active
                          ? tr('settings.switchingModesStopsTheCurrentBot')
                          : tr('settings.simulateMatchesWithoutLaunchingTheGame')}
                </p>
              </div>
              <button
                className="setting-switch demo-switch"
                role="switch"
                type="button"
                aria-labelledby="demo-label"
                aria-describedby="demo-help"
                aria-checked={demo}
                disabled={!canSwitchMode}
                onClick={() => void setDemoMode(!demo)}
              />
            </div>
          </section>
          <section className="setting-row" hidden={tab !== 'game'}>
            <h2>{tr('settings.gameAudio')}</h2>
            <BackgroundSound
              key={sound?.state === 'ready' ? sound.sessionId : feed.connection}
              sound={sound}
              connection={feed.connection}
            />
          </section>
          <div hidden={tab !== 'advisor'}>
            <AdvisorSettings />
          </div>
          <section hidden={tab !== 'appearance'}>
            <h2>{tr('settings.appearance')}</h2>
            <div className="setting-row">
              <strong>{tr('settings.theme')}</strong>
              <div className="agent-actions">
                {Object.entries({
                  dark: tr('settings.dark'),
                  light: tr('settings.light'),
                  system: tr('settings.systemDefault'),
                }).map(([value, name]) => (
                  <button
                    key={value}
                    className="agent-button"
                    aria-pressed={theme === value}
                    onClick={() => setTheme(value)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
            <LanguagePicker language={language} onChange={onLanguage} />
          </section>
          <section hidden={tab !== 'about'}>
            <h2>RA3 Agent</h2>
            <p>
              {tr('settings.desktopVersion')} {__DESKTOP_VERSION__}
            </p>
            <details className="troubleshooting">
              <summary>{tr('settings.troubleshooting')}</summary>
              {status?.source === 'native' && status.gameBuild && (
                <p>
                  {tr('settings.gameVersion')} {status.gameBuild}
                </p>
              )}
              {status?.captureHealth && (
                <p>
                  {status.captureHealth.pid ? tr('settings.process') + ' ' + status.captureHealth.pid + ' · ' : ''}
                  {
                    {
                      unknown: tr('settings.windowUnknown'),
                      no_visible_window: tr('settings.noVisibleWindow'),
                      responsive: tr('settings.responsive'),
                      unresponsive: tr('settings.unresponsive'),
                    }[status.captureHealth.window]
                  }{' '}
                  {tr('settings.poll')} {status.captureHealth.pollMs} ms
                </p>
              )}
              <div className="bot-filters">
                <button className="agent-button" disabled={diagnosticBusy} onClick={() => void diagnostic('export')}>
                  {tr('common.exportDiagnostics')}
                </button>
                <button className="agent-button" disabled={diagnosticBusy} onClick={() => void diagnostic('open')}>
                  {tr('settings.openReportsFolder')}
                </button>
              </div>
              {diagnosticMessage && <p role="status">{diagnosticMessage}</p>}
            </details>
          </section>
        </section>
      </div>
    </>
  );
}

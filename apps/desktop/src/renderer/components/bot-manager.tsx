import { exampleText } from '../../i18n/game';
import { translatedLabels, tr } from '../../i18n';
import { BenchmarkPanel, type BenchmarkResult } from './bot-benchmark';
import type { OpenReplay } from './bot-inspector';
import type { Versions } from '../../bot-api';
import { useEffect, useState } from 'react';
import type { AgentMode } from '../../agent-api';
import { botName, type Battle } from '@/lib/use-battle';
import type { BotRequest, LocalBot } from '../../bot-api';
import type { Feed } from '../../feed';

const modeNames: Record<AgentMode, string> = translatedLabels({
  observe: 'common.observeOnly',
  control: 'bots.autoControl',
  paused: 'common.paused',
});
const factions: Record<string, string> = translatedLabels({
  allies: 'common.allies',
  soviet: 'common.soviets',
  japan: 'common.empireOfTheRisingSun',
  any: 'bots.allFactions',
});
const botSources: Record<LocalBot['kind'], string> = translatedLabels({
  example: 'bots.builtIn',
  project: 'bots.localProject',
  script: 'bots.importScript',
});

function BotDetails({ bot }: { bot: LocalBot }) {
  const { metadata } = bot;
  const describe = (field: 'tags' | 'description', text: string) =>
    bot.kind === 'example' ? exampleText(bot.id, field, text) : text;
  const details = [
    tr('bots.botSource') + ' ' + botSources[bot.kind],
    metadata?.faction && factions[metadata.faction],
    describe('tags', metadata?.tags?.join(' · ') ?? ''),
    metadata?.author && tr('bots.author') + ' ' + metadata.author,
  ].filter(Boolean);
  return (
    <div className="bot-description">
      {metadata?.description && <p>{describe('description', metadata.description)}</p>}
      <p className="bot-meta">{details.join(' · ')}</p>
    </div>
  );
}

export function BotManagerPage({ feed, battle, onReplay }: { feed: Feed; battle: Battle; onReplay: OpenReplay }) {
  const { library, agent, selected, active, busy } = battle;
  const [view, setView] = useState<'benchmark' | 'versions'>('benchmark');
  const [chosenTemplate, setTemplate] = useState('');
  const template = library?.templates.includes(chosenTemplate) ? chosenTemplate : (library?.templates[0] ?? '');
  const [creating, setCreating] = useState(false);
  const [versions, setVersions] = useState<Versions>();
  const [report, setReport] = useState<BenchmarkResult>();
  useEffect(() => {
    setReport(undefined);
    setVersions(undefined);
    setView('benchmark');
  }, [library?.selectedId]);

  async function request(value: BotRequest) {
    const reply = await battle.request(value);
    if (!reply.ok) return;
    if (reply.report) {
      setReport({ value: reply.report, file: reply.file, reportId: reply.reportId });
      setView('benchmark');
    } else if (value.type === 'save-benchmark' && reply.file) {
      setReport(previous => (previous?.reportId === value.reportId ? { ...previous, file: reply.file } : previous));
    } else if (reply.versions) {
      setVersions(reply.versions);
      setView('versions');
    } else if (value.type === 'create') {
      setCreating(false);
    }
  }

  const isActive = !!selected && selected.id === active?.id;
  const work = selected && library?.work[selected.id];
  const status = feed.connection === 'connected' ? feed.status : undefined;
  const bot = isActive ? agent?.bot : undefined;
  const waiting = !status
    ? tr('bots.waitingForMatchData')
    : status.gamePhase !== 'in_match'
      ? tr('bots.waitingForMatch')
      : !agent?.canObserve && !bot?.error
        ? tr('common.waitingForFreshData')
        : '';
  const activity =
    work?.phase === 'building'
      ? tr('bots.building')
      : work?.phase === 'installing'
        ? tr('bots.installingDependencies')
        : isActive
          ? bot?.error
            ? tr('common.runFailed')
            : waiting || modeNames[agent?.mode ?? 'observe']
          : tr('bots.notStarted');
  const issue = bot?.error || (work?.phase === 'error' ? work.message : undefined);
  const entry = work?.entry ?? selected?.entry ?? 'dist/bot.*';

  const select = (id: string) => {
    if (id) void request({ type: 'select', id });
  };
  const itemName = (item: LocalBot) => botName(item) + (item.id === active?.id ? ' ' + tr('bots.running') : '');

  return (
    <section aria-label={tr('bots.manageBots')}>
      <div className="bot-layout">
        <aside className="bot-list" aria-label={tr('bots.localBots')}>
          <div className="bot-create">
            <button
              className="agent-button"
              aria-expanded={creating}
              type="button"
              disabled={busy || !library}
              onClick={() => setCreating(!creating)}
            >
              {tr('bots.newProject')}
            </button>
            {creating && (
              <div className="bot-filters">
                <select
                  aria-label={tr('bots.projectTemplate')}
                  value={template}
                  onChange={e => setTemplate(e.target.value)}
                >
                  {library?.templates.map(name => (
                    <option key={name} value={name}>
                      {exampleText(name, 'name', library.templateNames?.[name] ?? name)}
                    </option>
                  ))}
                </select>
                <button
                  className="agent-button"
                  data-tone="primary"
                  disabled={busy}
                  onClick={() => void request({ type: 'create', template })}
                >
                  {tr('bots.chooseLocationAndCreate')}
                </button>
              </div>
            )}
          </div>
          <div className="agent-actions bot-import">
            <button
              className="agent-button"
              type="button"
              disabled={busy || !library}
              onClick={() => void request({ type: 'import', kind: 'project' })}
            >
              {tr('bots.importProject')}
            </button>
            <button
              className="agent-button"
              type="button"
              disabled={busy || !library}
              onClick={() => void request({ type: 'import', kind: 'script' })}
            >
              {tr('bots.importScript')}
            </button>
          </div>
          <label className="bot-picker">
            <span>{tr('bots.localBots')}</span>
            <select
              value={selected?.id ?? ''}
              disabled={busy || !library}
              onChange={event => select(event.target.value)}
            >
              <option value="" disabled>
                {tr('common.selectBot')}
              </option>
              {library?.items.map(item => (
                <option value={item.id} key={item.id}>
                  {itemName(item)}
                </option>
              ))}
            </select>
          </label>
          <ul>
            {library?.items.map(item => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={selected?.id === item.id}
                  disabled={busy}
                  onClick={() => select(item.id)}
                >
                  <strong>{botName(item)}</strong>
                  <span>{item.id === active?.id ? tr('bots.runningLabel') : botSources[item.kind]}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
        <div className="bot-main">
          {!selected ? (
            <div className="bot-empty">
              <h2>{library ? tr('bots.chooseABotToRun') : tr('bots.loadingBots')}</h2>
              {library && <p>{tr('bots.startWithABuiltInBot')}</p>}
            </div>
          ) : (
            <>
              <header className="bot-heading">
                <div>
                  <h2>{botName(selected)}</h2>
                  <BotDetails bot={selected} />
                  {selected.path && (
                    <p className="bot-path" title={selected.path}>
                      {selected.path}
                    </p>
                  )}
                </div>
                <span className="bot-activity" data-control={isActive && agent?.mode === 'control'} role="status">
                  {activity}
                </span>
              </header>
              {selected.kind === 'project' && !isActive && (
                <p className="bot-path">
                  {tr('bots.entry')} {entry} · {work?.entry ? tr('bots.built') : tr('bots.buildRequired')}
                </p>
              )}
              {active && !isActive && (
                <p className="bot-active-hint">
                  {tr('bots.activeBot')}{' '}
                  <button type="button" className="bot-text-button" disabled={busy} onClick={() => select(active.id)}>
                    {botName(active)}
                  </button>
                </p>
              )}
              {selected.kind !== 'example' && !isActive && (
                <p className="bot-path">{tr('bots.onlyInstallOrRunProjectsYou')}</p>
              )}
              {(isActive || selected.kind === 'project') && (
                <div className="agent-actions bot-actions">
                  {isActive && (
                    <button
                      className="agent-button"
                      type="button"
                      disabled={busy}
                      onClick={() => void request({ type: 'reload', id: selected.id })}
                    >
                      {tr('bots.reload')}
                    </button>
                  )}
                  {selected.kind === 'project' && (
                    <button
                      className="agent-button"
                      type="button"
                      disabled={busy}
                      onClick={() => void request({ type: 'edit', id: selected.id })}
                    >
                      {tr('bots.openInVsCode')}
                    </button>
                  )}
                  {selected.kind === 'project' && (
                    <button
                      className="agent-button"
                      type="button"
                      disabled={busy || isActive}
                      onClick={() => void request({ type: 'install', id: selected.id })}
                    >
                      {tr('bots.installDependencies')}
                    </button>
                  )}
                </div>
              )}
              {selected.kind !== 'example' && (
                <div className="bot-options">
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.autoReload}
                      disabled={busy}
                      onChange={event =>
                        void request({ type: 'watch', id: selected.id, enabled: event.target.checked })
                      }
                    />{' '}
                    {tr('bots.reloadOnFileChange')}
                  </label>
                  <button
                    type="button"
                    className="bot-text-button"
                    disabled={busy}
                    onClick={() => void request({ type: 'remove', id: selected.id })}
                  >
                    {tr('bots.removeFromList')}
                  </button>
                </div>
              )}
              {issue && (
                <div className="bot-issue bot-diagnostic-body" key={selected.id + issue}>
                  <p role="alert">{bot?.error ? tr('common.runFailed') : tr('bots.projectOperationFailed')}</p>
                  <details>
                    <summary>{tr('bots.viewErrorLog')}</summary>
                    <pre>{[...(bot?.error ? bot.logs : (work?.lines ?? [])), issue].join('\n')}</pre>
                  </details>
                </div>
              )}
              <div className="bot-diagnostics">
                {selected.kind === 'example' ? (
                  <h3>{tr('bots.benchmarks')}</h3>
                ) : (
                  <div className="bot-tabs" aria-label={tr('bots.botDiagnostics')}>
                    <button type="button" aria-pressed={view === 'benchmark'} onClick={() => setView('benchmark')}>
                      {tr('bots.benchmarks')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={view === 'versions'}
                      onClick={() => {
                        setView('versions');
                        if (selected.kind === 'project') void request({ type: 'versions', id: selected.id });
                      }}
                    >
                      {tr('bots.version')}
                    </button>
                  </div>
                )}
                {view === 'benchmark' ? (
                  <BenchmarkPanel
                    key={selected.id}
                    library={library}
                    selected={selected}
                    busy={busy}
                    report={report}
                    request={request}
                    simulating={battle.pending === 'simulate'}
                    simulate={async trigger => {
                      const reply = await battle.request({ type: 'simulate', id: selected.id });
                      onReplay(reply, trigger, botName(selected));
                    }}
                    cancel={() => request({ type: 'cancel-benchmark' })}
                  />
                ) : (
                  <div className="bot-diagnostic-body">
                    <form
                      className="bot-filters bot-bench-controls"
                      key={selected.id + '/' + (selected.versionLabel ?? '')}
                      onSubmit={event => {
                        event.preventDefault();
                        const data = new FormData(event.currentTarget);
                        void request({
                          type: 'label-version',
                          id: selected.id,
                          label: String(data.get('version') ?? ''),
                        });
                      }}
                    >
                      <label>
                        {tr('bots.localVersionLabel')}
                        <input
                          name="version"
                          type="text"
                          maxLength={60}
                          defaultValue={selected.versionLabel}
                          placeholder={tr('bots.eGNewOpening')}
                        />
                      </label>
                      <button className="agent-button" disabled={busy}>
                        {tr('bots.saveLabel')}
                      </button>
                    </form>
                    {versions && (
                      <>
                        <p>
                          {tr('bots.hostApiV')}
                          {versions.host} {tr('bots.projectApiV')}
                          {versions.declared}
                          {!versions.compatible && ' ' + tr('bots.incompatibleApiVersion')}
                        </p>
                        {versions.rows.map(row => (
                          <p key={row.name}>
                            {row.name}　{row.current ?? tr('bots.notInstalled')} {tr('bots.bundled')} {row.target}
                            {!row.managed
                              ? ' ' + tr('bots.managedManually')
                              : row.changed
                                ? ' ' + tr('bots.contentOrVersionDiffers')
                                : ' ' + tr('bots.matched')}
                          </p>
                        ))}
                        {versions.upgradable && (
                          <>
                            <p>{tr('bots.replacesAndReinstallsSdkAndRunner')}</p>
                            <button
                              className="agent-button"
                              disabled={busy || isActive}
                              onClick={() => void request({ type: 'upgrade', id: selected.id })}
                            >
                              {isActive ? tr('bots.stopToUpdate') : tr('bots.updateToBundledVersion')}
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

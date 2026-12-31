import { translatedLabels, tr, locale } from '../../i18n';
import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { defaultConfig, paths, providerFor, providers, switchProtocol } from '@/lib/advisor-models';
import type { AdvisorRequest, AdvisorState, AdvisorView, LlmConfig, ModelProfile } from '../../advisor-api';

function useAdvisor() {
  const [state, setState] = useState<AdvisorState>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let initial = true;
    const stop = window.ra3.onAdvisorChanged(update => {
      initial = false;
      setState(update);
    });
    void window.ra3.getAdvisor().then(
      value => {
        if (initial) setState(value);
      },
      () => {
        if (initial) setError(tr('advisor.couldNotLoadAdvisorSettings'));
      },
    );
    return () => {
      initial = false;
      stop();
    };
  }, []);
  async function send(request: AdvisorRequest) {
    setError('');
    setBusy(true);
    try {
      const reply = await window.ra3.requestAdvisor(request);
      if (!reply.ok) setError(reply.reason);
      return reply.ok;
    } catch {
      setError(tr('advisor.advisorDidNotRespondTryAgain'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { state, busy, send, error: error || state?.error };
}

function Editor({
  profile,
  busy,
  save,
  cancel,
}: {
  profile?: ModelProfile;
  busy: boolean;
  save: (config: LlmConfig, key?: string) => void;
  cancel: () => void;
}) {
  const original = profile ? providerFor(profile.config) : providers[0];
  const [provider, choose] = useState(original);
  const [config, edit] = useState(() => profile?.config ?? defaultConfig(original));
  const retained =
    profile?.hasKey && profile.config.protocol === config.protocol && profile.config.endpoint === config.endpoint;
  return (
    <form
      className="advisor-form"
      onSubmit={event => {
        event.preventDefault();
        const key = String(new FormData(event.currentTarget).get('key') ?? '').trim();
        save(config, key || undefined);
      }}
    >
      <label>
        {tr('advisor.provider')}
        <select
          name="provider"
          value={provider?.name ?? 'custom'}
          onChange={e => {
            const next = providers.find(p => p.name === e.target.value);
            choose(next);
            edit(profile && original === next ? profile.config : defaultConfig(next));
          }}
        >
          {providers.map(p => (
            <option key={p.name}>{p.name}</option>
          ))}
          <option value="custom">{tr('advisor.custom')}</option>
        </select>
      </label>
      {provider ? (
        <label>
          {tr('advisor.modelId')}
          <select name="model" value={config.model} onChange={e => edit({ ...config, model: e.target.value })}>
            {provider.models.map(id => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <label>
            {tr('advisor.apiProtocol')}
            <select
              name="protocol"
              value={config.protocol}
              onChange={e => edit(switchProtocol(config, e.target.value as LlmConfig['protocol']))}
            >
              <option value="responses">Responses API</option>
              <option value="chat-completions">Chat Completions</option>
              <option value="anthropic">Anthropic Messages</option>
            </select>
          </label>
          <label className="advisor-wide">
            {tr('advisor.fullEndpointUrl')}
            <input
              name="endpoint"
              type="url"
              spellCheck={false}
              required
              maxLength={2048}
              value={config.endpoint}
              placeholder={'https://example.com' + paths[config.protocol]}
              onChange={e => edit({ ...config, endpoint: e.target.value })}
            />
          </label>
          <label className="advisor-wide">
            {tr('advisor.modelId')}
            <input
              name="model"
              spellCheck={false}
              required
              maxLength={256}
              placeholder={tr('advisor.modelNameFromYourProvider')}
              value={config.model}
              onChange={e => edit({ ...config, model: e.target.value })}
            />
          </label>
        </>
      )}
      <label className="advisor-wide">
        {tr('advisor.apiKey')}
        <input
          type="password"
          autoComplete="new-password"
          name="key"
          key={config.endpoint + config.protocol}
          required={!!provider && !retained}
          maxLength={8192}
          placeholder={
            retained
              ? tr('advisor.encryptedLeaveBlankToReuse')
              : provider
                ? tr('advisor.enter') + ' ' + provider.name + ' ' + tr('advisor.apiKey')
                : tr('advisor.optionalForLocalEndpointsWithoutAuthentication')
          }
        />
      </label>
      <p className="advisor-wide">
        {tr('advisor.dataNotice', { endpoint: provider?.name ?? tr('advisor.theConfiguredEndpoint') })}
      </p>
      <div className="agent-actions advisor-wide">
        <button disabled={busy} className="agent-button" data-tone="primary">
          {tr('advisor.saveAndEnable')}
        </button>
        <button disabled={busy} className="agent-button" type="button" onClick={cancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function profileLabel({ config }: ModelProfile) {
  return (providerFor(config)?.name ?? new URL(config.endpoint).host) + ' · ' + config.model;
}

function ModelOptions({ profiles, compact }: { profiles: ModelProfile[]; compact?: boolean }) {
  return (
    <>
      <option value="off">{tr('advisor.turnOff')}</option>
      {profiles.map(item => (
        <option key={item.id} value={item.id}>
          {compact && !profiles.some(p => p !== item && p.config.model === item.config.model)
            ? item.config.model
            : profileLabel(item)}
        </option>
      ))}
    </>
  );
}

export function AdvisorSwitch({
  advisor,
  sending,
}: {
  advisor: ReturnType<typeof useBattleAdvisor>;
  sending: boolean;
}) {
  const { state, profile, busy, send } = advisor;
  if (!state) return <span className="advisor-empty">{tr('advisor.loading')}</span>;
  if (!state.profiles.length) return <span className="advisor-empty">{tr('advisor.offAddAModelInSettings')}</span>;
  return (
    <label
      className="advisor-switch"
      title={profile ? profileLabel(profile) : tr('advisor.choosingAModelSendsMatchSummaries')}
    >
      <select
        aria-label={tr('advisor.advisorModel')}
        value={state.active}
        disabled={busy || sending}
        onChange={e => void send({ type: 'select', id: e.target.value })}
      >
        <ModelOptions profiles={state.profiles} compact />
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </label>
  );
}

export function AdvisorSettings() {
  const { state, error, busy, send } = useAdvisor();
  const [editing, setEditing] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [choice, setChoice] = useState<string>();
  const selected = state?.profiles.find(item => item.id === editing);
  const profile = state?.profiles.find(item => item.id === (choice ?? state.active));
  const active = state?.profiles.find(item => item.id === state.active);
  return (
    <section className="advisor-settings">
      <div className="setting-row">
        <h2>{tr('common.battleAdvisor')}</h2>
        <button className="bot-text-button" disabled={busy || !!editing || !state} onClick={() => setEditing('new')}>
          {tr('advisor.addModel')}
        </button>
      </div>
      {state && (
        <>
          <div className="advisor-choices">
            <select
              aria-label={tr('advisor.advisorMode')}
              value={choice ?? state.active}
              disabled={busy || !!editing}
              onChange={e => {
                setRemoving(undefined);
                const id = e.target.value;
                if (id === 'off') {
                  setChoice(undefined);
                  void send({ type: 'select', id });
                } else setChoice(id);
              }}
            >
              <ModelOptions profiles={state.profiles} />
            </select>
            {profile && !editing && (
              <div className="agent-actions">
                {removing === profile.id ? (
                  <>
                    <button
                      disabled={busy}
                      className="agent-button"
                      onClick={async () => {
                        if (await send({ type: 'remove', id: profile.id })) setChoice(undefined);
                      }}
                    >
                      {tr('advisor.confirmRemovalOfKeyAndSettings')}
                    </button>
                    <button className="agent-button" onClick={() => setRemoving(undefined)}>
                      {tr('common.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    {profile.id !== state.active && (
                      <button
                        className="agent-button"
                        data-tone="primary"
                        disabled={busy}
                        onClick={async () => {
                          if (await send({ type: 'select', id: profile.id })) setChoice(undefined);
                        }}
                      >
                        {tr('advisor.enableModel')}
                      </button>
                    )}
                    <button className="agent-button" disabled={busy} onClick={() => setEditing(profile.id)}>
                      {tr('advisor.edit')}
                    </button>
                    <button className="agent-button" disabled={busy} onClick={() => setRemoving(profile.id)}>
                      {tr('advisor.remove')}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {!editing && profile && profile !== active && (
            <p>{tr('advisor.enableNotice', { endpoint: profile.config.endpoint })}</p>
          )}
          {editing && (
            <Editor
              profile={selected}
              busy={busy}
              cancel={() => setEditing(undefined)}
              save={async (config, key) => {
                if (await send({ type: 'save', id: selected?.id, config, key })) {
                  setChoice(undefined);
                  setEditing(undefined);
                }
              }}
            />
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

const messages = translatedLabels({
  auth: 'advisor.authenticationFailedCheckYourApiKey',
  invalid_request: 'advisor.requestRejectedCheckTheEndpointAnd',
  unsupported: 'advisor.jsonOutputUnavailableChooseAnotherModel',
  rate_limit: 'advisor.rateLimitReachedTryAgainLater',
  unavailable: 'advisor.modelTemporarilyUnavailable',
  timeout: 'advisor.analysisTimedOut',
  cancelled: 'advisor.analysisCanceled',
  invalid_response: 'advisor.invalidResponseFormatOrEvidence',
  budget: 'common.budgetReached',
  outdated: 'advisor.conditionsChangedAnalyzeOrAskAgain',
});

function replyText(reply?: AdvisorView['replies'][number]) {
  if (!reply) return tr('advisor.questionInterruptedAskAgain');
  return reply.error ? messages[reply.error] : (reply.answer?.text ?? tr('advisor.generatingAnswer'));
}

export function replyPreview(reply?: AdvisorView['replies'][number]) {
  return (reply?.historical ? tr('advisor.pastAnswerPrefix') + ' ' : '') + replyText(reply);
}

export function ModelReply({ reply }: { reply?: AdvisorView['replies'][number] }) {
  if (!reply)
    return (
      <p>
        <small>{replyText(reply)}</small>
      </p>
    );
  return (
    <>
      <small>
        {tr('advisor.aiAdvisor')}
        {reply.historical && ' ' + tr('advisor.pastAnswerSuffix')}
      </small>
      <p
        className={reply.error ? 'advisor-failure' : undefined}
        role={!reply.error && !reply.answer ? 'status' : undefined}
      >
        {replyText(reply)}
      </p>
      {!reply.error && reply.answer && (
        <details>
          <summary>{tr('advisor.viewEvidence', { sequence: reply.sequence })}</summary>
          {reply.answer.sources.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </details>
      )}
    </>
  );
}

function AdviceRow({ item, source }: { item: AdvisorView['alerts'][number]; source: string }) {
  return (
    <article data-priority={item.priority}>
      <strong>
        <span>
          {{ critical: tr('advisor.critical'), high: tr('advisor.high'), normal: tr('advisor.normal') }[item.priority]}
        </span>
        {item.title}
      </strong>
      <p>{item.suggestion}</p>
      <details>
        <summary>
          {source} {tr('advisor.viewEvidenceLabel')}
        </summary>
        {item.sources.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </details>
    </article>
  );
}

export function useBattleAdvisor(matchId: string) {
  const advisor = useAdvisor();
  const { state, busy } = advisor;
  const view = state?.view?.matchId === matchId ? state.view : undefined;
  const [remaining, setRemaining] = useState(0);
  const last = view?.budget.lastRequest;
  useEffect(() => {
    if (!last) {
      setRemaining(0);
      return;
    }
    const update = () => setRemaining(Math.max(0, Math.ceil((last + 10000 - Date.now()) / 1000)));
    update();
    const timer = setInterval(() => {
      update();
      if (last + 10000 <= Date.now()) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [last]);
  const profile = state?.profiles.find(p => p.id === state.active);
  const blocked = !view
    ? tr('advisor.waitingForAFreshSnapshot')
    : view.error === 'budget'
      ? messages.budget
      : busy || view.analyzing
        ? tr('advisor.processing')
        : remaining
          ? remaining + ' ' + tr('advisor.sUntilNextQuestion')
          : undefined;
  return { ...advisor, matchId, view, profile, remaining, blocked };
}

export function AdvisorPanel({ advisor, fresh }: { advisor: ReturnType<typeof useBattleAdvisor>; fresh: boolean }) {
  const { matchId, view, state, busy, error, send, profile, remaining, blocked } = advisor;
  if (!state || !profile || !fresh) return null;
  return (
    <section className="advisor-panel" aria-label={tr('advisor.analysisAndAlerts')}>
      <div className="setting-row">
        <strong>{tr('advisor.modelAnalysis')}</strong>
        <button className="agent-button" disabled={!!blocked} onClick={() => void send({ type: 'analyze', matchId })}>
          {view?.analyzing
            ? tr('advisor.analyzing')
            : remaining
              ? remaining + ' ' + tr('advisor.sUntilNextAnalysis')
              : tr('advisor.analyzeNow')}
        </button>
      </div>
      {view && (
        <p className="advisor-meta">
          {tr('advisor.thisMatch')} {view.budget.requests} {tr('advisor.requests')}
          {!!view.budget.requests &&
            !view.analyzing &&
            ' · ' +
              (view.budget.estimated ? tr('advisor.about') + ' ' : '') +
              view.budget.tokens.toLocaleString(locale()) +
              ' tokens'}
        </p>
      )}
      {view?.alerts.map((row, index) => (
        <AdviceRow key={row.title + index} item={row} source={tr('advisor.battleData')} />
      ))}
      {view?.recommendations.map((row, index) => (
        <AdviceRow key={index} item={row} source={tr('advisor.modelFrame', { sequence: view.analyzed?.sequence })} />
      ))}
      <div role="status">
        {error || view?.error ? (
          <p className="advisor-failure">{error || messages[view!.error!]}</p>
        ) : !view ? (
          <p>{tr('advisor.waitingForAFreshSnapshot')}</p>
        ) : (
          !view.alerts.length &&
          !view.recommendations.length && (
            <p>
              {view.analyzing
                ? tr('advisor.analyzingTheMatch')
                : view.analyzed
                  ? tr('advisor.noNewRecommendations')
                  : tr('advisor.noUrgentAlerts')}
            </p>
          )
        )}
      </div>
      {view && (
        <details className="advisor-summary">
          <summary>{tr('advisor.matchSummary')}</summary>
          {view.summary.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {state.canExport && (
            <button disabled={busy} className="bot-text-button" onClick={() => void send({ type: 'export', matchId })}>
              {tr('advisor.exportAnalysis')}
            </button>
          )}
        </details>
      )}
    </section>
  );
}

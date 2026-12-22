import { useEffect, useState } from 'react';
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
        if (initial) setError('无法读取参谋设置。');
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
      setError('参谋没有响应，请重试。');
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { state, busy, send, error: error || state?.error };
}

const paths: Record<LlmConfig['protocol'], string> = {
  responses: '/v1/responses',
  'chat-completions': '/v1/chat/completions',
  anthropic: '/v1/messages',
};

const presets: Record<string, LlmConfig> = {
  OpenAI: { protocol: 'responses', endpoint: 'https://api.openai.com' + paths.responses, model: '', output: 'json' },
  DeepSeek: {
    protocol: 'chat-completions',
    endpoint: 'https://api.deepseek.com/chat/completions',
    model: '',
    output: 'json',
  },
  Claude: { protocol: 'anthropic', endpoint: 'https://api.anthropic.com' + paths.anthropic, model: '', output: 'text' },
  本地服务: {
    protocol: 'chat-completions',
    endpoint: 'http://127.0.0.1:11434' + paths['chat-completions'],
    model: '',
    output: 'text',
  },
  自定义: { protocol: 'responses', endpoint: '', model: '', output: 'text' },
};

function switchProtocol(config: LlmConfig, protocol: LlmConfig['protocol']): LlmConfig {
  let { endpoint, output } = config;
  const path = paths[config.protocol];
  // A protocol change must not suggest an incompatible provider as the destination for a new key.
  if (
    endpoint === presets.DeepSeek.endpoint ||
    endpoint === presets.Claude.endpoint ||
    (endpoint.startsWith('https://api.openai.com/') && protocol === 'anthropic')
  ) {
    endpoint = '';
  } else if (endpoint.endsWith(path)) {
    endpoint = endpoint.slice(0, -path.length) + paths[protocol];
  }
  if (protocol === 'anthropic' && output === 'json') output = 'text';
  return { ...config, protocol, endpoint, output };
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
  const [config, edit] = useState(profile?.config ?? presets.OpenAI);
  const [preset, choose] = useState(profile ? '自定义' : 'OpenAI');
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
        服务预设
        <select
          value={preset}
          onChange={e => {
            choose(e.target.value);
            edit(presets[e.target.value]);
          }}
        >
          {Object.keys(presets).map(name => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label>
        接口协议
        <select
          value={config.protocol}
          onChange={e => {
            choose('自定义');
            edit(switchProtocol(config, e.target.value as LlmConfig['protocol']));
          }}
        >
          <option value="responses">Responses API</option>
          <option value="chat-completions">Chat Completions</option>
          <option value="anthropic">Anthropic Messages</option>
        </select>
      </label>
      <label className="advisor-wide">
        完整接口地址
        <input
          name="endpoint"
          type="url"
          spellCheck={false}
          required
          maxLength={2048}
          value={config.endpoint}
          placeholder={'https://example.com' + paths[config.protocol]}
          onChange={e => {
            choose('自定义');
            edit({ ...config, endpoint: e.target.value });
          }}
        />
      </label>
      <label>
        模型 ID
        <input
          name="model"
          spellCheck={false}
          required
          maxLength={256}
          placeholder="填写服务商提供的模型名称"
          value={config.model}
          onChange={e => edit({ ...config, model: e.target.value })}
        />
      </label>
      <label>
        输出格式
        <select
          value={config.output}
          onChange={e => edit({ ...config, output: e.target.value as LlmConfig['output'] })}
        >
          <option value="text">文本</option>
          {config.protocol !== 'anthropic' && <option value="json">JSON</option>}
          <option value="schema">JSON Schema</option>
        </select>
      </label>
      <label className="advisor-wide">
        API 密钥
        <input
          type="password"
          autoComplete="new-password"
          name="key"
          key={config.endpoint + config.protocol}
          maxLength={8192}
          placeholder={retained ? '已加密保存，留空沿用' : '本地免鉴权服务可留空'}
        />
      </label>
      <p className="advisor-wide">
        启用后会发送经济、生产、兵力和可见敌情摘要。提问时还会发送本次问题。模型调用可能产生费用。密钥由系统加密保存。
      </p>
      <div className="agent-actions advisor-wide">
        <button disabled={busy} className="agent-button" data-tone="primary">
          保存并启用
        </button>
        <button disabled={busy} className="agent-button" type="button" onClick={cancel}>
          取消
        </button>
      </div>
    </form>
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
        <h2>战局参谋</h2>
        <button className="bot-text-button" disabled={busy || !!editing || !state} onClick={() => setEditing('new')}>
          添加模型
        </button>
      </div>
      {state && (
        <>
          <div className="advisor-choices">
            <select
              aria-label="战局参谋模式"
              value={choice ?? state.active}
              disabled={busy || !!editing}
              onChange={e => {
                setRemoving(undefined);
                const id = e.target.value;
                if (id === 'local' || id === 'off') {
                  setChoice(undefined);
                  void send({ type: 'select', id });
                } else setChoice(id);
              }}
            >
              <option value="off">关闭</option>
              <option value="local">仅本地提醒</option>
              {state.profiles.map(item => (
                <option key={item.id} value={item.id}>
                  {item.config.model} · {new URL(item.config.endpoint).host}
                </option>
              ))}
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
                      确认移除密钥和配置
                    </button>
                    <button className="agent-button" onClick={() => setRemoving(undefined)}>
                      取消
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
                        启用模型
                      </button>
                    )}
                    <button className="agent-button" disabled={busy} onClick={() => setEditing(profile.id)}>
                      编辑
                    </button>
                    <button className="agent-button" disabled={busy} onClick={() => setRemoving(profile.id)}>
                      移除
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {active && (
            <p>
              正在使用 {active.config.model} · {active.config.endpoint}。重启后默认关闭。
            </p>
          )}
          {!editing && profile && profile !== active && (
            <p>启用后向 {profile.config.endpoint} 发送战局摘要和你提交的问题，可能产生费用。</p>
          )}
          {!editing && !profile && <p>本地提醒不联网。启用模型后，参谋会在对局页给出建议。</p>}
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

const messages = {
  auth: '鉴权失败，请在设置中检查密钥。',
  invalid_request: '请求被拒绝，请检查接口地址和模型 ID。',
  unsupported: '请更换输出格式。',
  rate_limit: '模型请求受限，稍后重试。',
  unavailable: '模型服务暂时无法连接。',
  timeout: '分析超时。',
  cancelled: '分析已取消。',
  invalid_response: '模型回答未通过格式或证据检查。',
  budget: '本局模型用量已达上限。',
  outdated: '战况已变化，请重新分析或提问。',
};

function replyText(reply?: AdvisorView['replies'][number]) {
  if (!reply) return '本次问答已中断，请重新提问。';
  return reply.error ? messages[reply.error] : (reply.answer?.text ?? '模型正在回答…');
}

export function replyPreview(reply?: AdvisorView['replies'][number]) {
  return (reply?.historical ? '历史回答 · ' : '') + replyText(reply);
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
      <small>模型参谋{reply.historical && ' · 历史回答'}</small>
      <p
        className={reply.error ? 'advisor-failure' : undefined}
        role={!reply.error && !reply.answer ? 'status' : undefined}
      >
        {replyText(reply)}
      </p>
      {!reply.error && reply.answer && (
        <details>
          <summary>第 {reply.sequence} 帧 · 查看依据</summary>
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
        <span>{{ critical: '紧急', high: '优先', normal: '建议' }[item.priority]}</span>
        {item.title}
      </strong>
      <p>{item.suggestion}</p>
      <details>
        <summary>{source} · 查看依据</summary>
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
    ? '等待有效快照…'
    : view.error === 'budget'
      ? messages.budget
      : busy || view.analyzing
        ? '模型处理中…'
        : remaining
          ? remaining + ' 秒后可提问'
          : undefined;
  return { ...advisor, matchId, view, profile, remaining, blocked };
}

export function AdvisorPanel({ advisor, fresh }: { advisor: ReturnType<typeof useBattleAdvisor>; fresh: boolean }) {
  const { matchId, view, state, busy, error, send, profile, remaining, blocked } = advisor;
  if (!state || (state.active === 'off' && !state.error) || !fresh) return null;
  const model = profile?.config.model;
  return (
    <section className="advisor-panel" aria-label="分析与提醒">
      <div className="setting-row">
        <strong>{model ? '模型分析' : '本地提醒'}</strong>
        {model && (
          <button className="agent-button" disabled={!!blocked} onClick={() => void send({ type: 'analyze', matchId })}>
            {view?.analyzing ? '分析中…' : remaining ? remaining + ' 秒后可分析' : '立即分析'}
          </button>
        )}
      </div>
      {model && view && (
        <p className="advisor-meta">
          {model} · 本局 {view.budget.requests} 次
          {!!view.budget.requests &&
            !view.analyzing &&
            ' · ' + (view.budget.estimated ? '约 ' : '') + view.budget.tokens.toLocaleString() + ' tokens'}
        </p>
      )}
      {view?.alerts.map((row, index) => (
        <AdviceRow key={row.title + index} item={row} source="本地提醒" />
      ))}
      {view?.recommendations.map((row, index) => (
        <AdviceRow key={index} item={row} source={'模型 · 第 ' + view.analyzed?.sequence + ' 帧'} />
      ))}
      <div role="status">
        {error || view?.error ? (
          <p className="advisor-failure">{error || messages[view!.error!]}</p>
        ) : !view ? (
          <p>等待有效快照…</p>
        ) : (
          !view.alerts.length &&
          !view.recommendations.length && (
            <p>
              {view.analyzing ? '正在分析当前战局…' : view.analyzed ? '本次分析没有新的建议。' : '当前没有紧急提醒。'}
            </p>
          )
        )}
      </div>
      {view && (
        <details className="advisor-summary">
          <summary>战局摘要</summary>
          {view.summary.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {model && state.canExport && (
            <button disabled={busy} className="bot-text-button" onClick={() => void send({ type: 'export', matchId })}>
              导出本局分析
            </button>
          )}
        </details>
      )}
    </section>
  );
}

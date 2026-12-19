import { useEffect, useRef, useState } from 'react';
import type { AgentStatus } from '../../agent-api';
import {
  defaultScriptSource,
  scriptLimits,
  type ScriptActivation,
  type ScriptDraft,
  type ScriptLibrarySnapshot,
  type ScriptPlanState,
  type ScriptPreview,
  type ScriptPreviewDecision,
  type ScriptRef,
  type ScriptValidation,
} from '../../strategy-script';

const initialDraft: ScriptDraft = { name: '盟军补员', source: defaultScriptSource, tests: '' };
const testExample = JSON.stringify(
  [
    {
      name: '资金充足时扩大标枪兵储备',
      input: {
        credits: 1600,
        complete: true,
        owned: { peacekeeper: 3, javelin: 2 },
        queued: { peacekeeper: 0, javelin: 0 },
        remainingQueueCost: 0,
      },
      expected: { targets: { peacekeeper: 3, javelin: 5 }, reserveCredits: 500 },
    },
  ],
  null,
  2,
);

const planLabels: Record<ScriptPlanState, string> = {
  ready: '可安排训练',
  target_met: '已达补员目标',
  insufficient_funds: '资金不足',
  waiting_for_queue: '等待训练营空闲',
  no_producer: '暂无可用训练营',
  data_unavailable: '生产数据不完整',
  script_waiting: '本轮等待',
};
const unitNames = { peacekeeper: '维和步兵', javelin: '标枪导弹兵' };
const count = new Intl.NumberFormat('zh-CN');

function versionName(version: ScriptRef | null | undefined) {
  return version ? `${version.name} v${version.revision}` : '内置补员';
}

function PreviewColumn({ name, decision }: { name: string; decision: ScriptPreviewDecision }) {
  return (
    <div className="script-preview-column">
      <strong>{name}</strong>
      {decision.goal && (
        <dl>
          <div>
            <dt>维和步兵</dt>
            <dd>{count.format(decision.goal.targets.peacekeeper)}</dd>
          </div>
          <div>
            <dt>标枪导弹兵</dt>
            <dd>{count.format(decision.goal.targets.javelin)}</dd>
          </div>
          <div>
            <dt>预留资金</dt>
            <dd>{count.format(decision.goal.reserveCredits)}</dd>
          </div>
        </dl>
      )}
      <p>{decision.next ? `训练 1 名${unitNames[decision.next]}` : planLabels[decision.state]}</p>
    </div>
  );
}

export function StrategyScriptEditor({ status, hidden }: { status: AgentStatus | undefined; hidden: boolean }) {
  const [library, setLibrary] = useState<ScriptLibrarySnapshot>();
  const [draft, setDraft] = useState(initialDraft);
  const [selection, setSelection] = useState('');
  const [validation, setValidation] = useState<ScriptValidation>();
  const [preview, setPreview] = useState<Extract<ScriptPreview, { ok: true }>>();
  const [pending, setPending] = useState<string>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [readAttempt, setReadAttempt] = useState(0);
  const drafts = useRef(new Map<string, ScriptDraft>());
  const editor = useRef<HTMLTextAreaElement>(null);
  const previewPanel = useRef<HTMLElement>(null);
  const matchId = status?.matchId;
  const session = status?.reinforcementScript;
  const saved = library?.versions.find(
    version =>
      version.id === selection &&
      version.name === draft.name.trim() &&
      version.source === draft.source &&
      version.tests === draft.tests,
  );
  const preset = library?.versions.find(version => version.id === library.presetId);

  useEffect(() => {
    let mounted = true;
    void window.ra3.getScriptLibrary().then(
      result => {
        if (mounted) setLibrary(result);
      },
      () => {
        if (mounted) setMessage({ text: '无法读取脚本库', error: true });
      },
    );
    return () => {
      mounted = false;
    };
  }, [readAttempt]);

  useEffect(() => {
    setPreview(undefined);
  }, [matchId]);
  useEffect(() => {
    if (preview) previewPanel.current?.scrollIntoView({ block: 'nearest' });
  }, [preview]);

  function changeDraft(next: ScriptDraft) {
    setDraft(next);
    setValidation(undefined);
    setPreview(undefined);
    setMessage(undefined);
  }

  function selectVersion(id: string) {
    drafts.current.set(selection, draft);
    setSelection(id);
    changeDraft(drafts.current.get(id) ?? library?.versions.find(version => version.id === id) ?? initialDraft);
  }

  async function run(label: string, work: () => Promise<void>) {
    if (pending) return;
    setPending(label);
    setMessage(undefined);
    try {
      await work();
    } catch {
      setMessage({ text: `${label}失败，请重试`, error: true });
    } finally {
      setPending(undefined);
    }
  }

  function revealLine(line: number, column: number) {
    const field = editor.current;
    if (!field) return;
    const offset = draft.source
      .split('\n')
      .slice(0, line - 1)
      .reduce((sum, text) => sum + text.length + 1, 0);
    field.focus();
    field.setSelectionRange(offset + column - 1, offset + column);
    const rowHeight = parseFloat(getComputedStyle(field).lineHeight);
    field.scrollTop = Math.max(0, line - 3) * rowHeight;
  }

  function activate(action: ScriptActivation['action']) {
    if (!matchId || !session) return;
    void run('切换脚本', async () => {
      const result = await window.ra3.activateScript({
        matchId,
        revision: session.revision,
        action,
        versionId: saved?.id,
      });
      if (!result.ok) setMessage({ text: result.reason, error: true });
    });
  }

  function setPreset(id: string | null) {
    void run('保存默认脚本', async () => {
      const result = await window.ra3.setScriptPreset(id);
      if (result.ok) {
        setLibrary(await window.ra3.getScriptLibrary());
        setMessage({ text: '已保存，将在下一局使用' });
      } else setMessage({ text: result.reason, error: true });
    });
  }

  return (
    <section
      id="strategy-script-editor"
      className="strategy-editor"
      aria-labelledby="strategy-editor-title"
      hidden={hidden}
    >
      <div className="script-editor-header">
        <div>
          <h3 id="strategy-editor-title">补员脚本</h3>
          {session && (
            <span>
              本局生效 <strong>{versionName(session.active)}</strong>
            </span>
          )}
        </div>
        <label>
          <span>脚本库</span>
          <select
            value={selection}
            disabled={!library || !!pending}
            onChange={event => selectVersion(event.target.value)}
          >
            <option value="">新草稿</option>
            {library?.versions.map(version => (
              <option key={version.id} value={version.id}>
                {versionName(version)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="script-editor-grid">
        <div className="script-edit-fields">
          <label className="script-name">
            名称
            <input
              type="text"
              value={draft.name}
              maxLength={scriptLimits.name}
              disabled={!!pending}
              onChange={event => changeDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="script-source">
            源码
            <textarea
              ref={editor}
              value={draft.source}
              maxLength={scriptLimits.source}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              disabled={!!pending}
              onChange={event => changeDraft({ ...draft, source: event.target.value })}
            />
          </label>
          <details className="script-test-editor">
            <summary>自定义测试</summary>
            <label>
              测试用例（JSON）
              <textarea
                rows={8}
                value={draft.tests}
                maxLength={scriptLimits.tests}
                spellCheck={false}
                disabled={!!pending}
                placeholder="[]"
                onChange={event => changeDraft({ ...draft, tests: event.target.value })}
              />
            </label>
            <button
              className="agent-button"
              type="button"
              disabled={!!pending || !!draft.tests.trim()}
              onClick={() => changeDraft({ ...draft, tests: testExample })}
            >
              填入示例
            </button>
          </details>
        </div>
        <div className="script-editor-actions">
          <div className="script-action-group">
            <button
              className="agent-button"
              type="button"
              disabled={!!pending}
              onClick={() =>
                void run('验证', async () => {
                  setValidation(await window.ra3.validateScript(draft));
                })
              }
            >
              验证
            </button>
            <button
              className="agent-button"
              type="button"
              disabled={!matchId || !status?.canObserve || !!pending}
              onClick={() =>
                void run('试跑', async () => {
                  if (!matchId) return;
                  setPreview(undefined);
                  const result = await window.ra3.previewScript(draft, matchId);
                  if (result.ok) setPreview(result);
                  else {
                    if (result.validation) setValidation(result.validation);
                    setMessage({ text: result.reason, error: true });
                  }
                })
              }
            >
              用当前对局试跑
            </button>
            <button
              className="agent-button"
              type="button"
              disabled={!library || !validation?.ok || !!pending || !!saved}
              onClick={() =>
                void run('保存版本', async () => {
                  const result = await window.ra3.saveScript(draft);
                  if (result.ok) {
                    drafts.current.set(selection, draft);
                    setLibrary(result.library);
                    setSelection(result.version.id);
                    setDraft(result.version);
                    setMessage({ text: `已保存 ${versionName(result.version)}` });
                  } else setValidation(result.validation);
                })
              }
            >
              保存版本
            </button>
          </div>
          <div className="script-action-group script-match-actions">
            <button
              className="agent-button script-primary"
              type="button"
              disabled={
                !!pending ||
                !saved ||
                !matchId ||
                !session ||
                session.active?.id === saved.id ||
                session.pending?.target?.id === saved.id
              }
              onClick={() => activate('activate')}
            >
              启用到本局
            </button>
            <button
              className="agent-button"
              type="button"
              disabled={!!pending || !matchId || !session || (!session.active && !session.previous && !session.pending)}
              onClick={() => activate('revert')}
            >
              {session?.pending ? '取消切换' : '回退'}
            </button>
            {session?.active && (
              <button
                className="agent-button"
                type="button"
                disabled={!!pending || !matchId || (!!session.pending && session.pending.target === null)}
                onClick={() => activate('builtin')}
              >
                使用内置
              </button>
            )}
          </div>
          <div className="script-preset">
            <span>
              新局默认 <strong>{versionName(library?.presetError ? null : preset)}</strong>
            </span>
            <div className="script-action-group">
              <button
                className="agent-button"
                type="button"
                disabled={!!pending || !saved || (saved.id === library?.presetId && !library?.presetError)}
                onClick={() => {
                  if (saved) setPreset(saved.id);
                }}
              >
                设为默认脚本
              </button>
              {preset && (
                <button className="agent-button" type="button" disabled={!!pending} onClick={() => setPreset(null)}>
                  恢复内置默认
                </button>
              )}
            </div>
          </div>
          <div className="script-feedback" role="status">
            {pending && <p>{pending}中…</p>}
            {session?.pending && <p>等待切换至 {versionName(session.pending.target)}</p>}
            {session?.fault && (
              <p data-error="true">
                {versionName(session.fault.version)} 已回退 · {session.fault.reason}
              </p>
            )}
            {library?.presetError && <p data-error="true">默认脚本未通过验证 · {library.presetError}</p>}
            {message && <p data-error={message.error}>{message.text}</p>}
            {!library && message?.error && (
              <button
                className="agent-button"
                type="button"
                onClick={() => {
                  setMessage(undefined);
                  setReadAttempt(attempt => attempt + 1);
                }}
              >
                重新读取脚本库
              </button>
            )}
          </div>
          {validation && (
            <div className="script-validation">
              {validation.diagnostics.length > 0 && (
                <ul>
                  {validation.diagnostics.map((issue, index) => (
                    <li key={index}>
                      {issue.line !== undefined && issue.column !== undefined ? (
                        <button
                          className="script-diagnostic"
                          type="button"
                          onClick={() => revealLine(issue.line!, issue.column!)}
                        >
                          {issue.line}:{issue.column}
                        </button>
                      ) : null}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              {validation.tests.length > 0 && (
                <details open={!validation.ok}>
                  <summary>
                    {validation.tests.filter(test => test.passed).length} / {validation.tests.length} 项测试通过
                  </summary>
                  <ul>
                    {validation.tests.map((test, index) => (
                      <li key={index} data-error={!test.passed}>
                        {test.passed ? '通过' : '失败'} · {test.name}
                        {test.error && <div>{test.error}</div>}
                        {!test.passed && !test.error && (
                          <div className="script-test-comparison">
                            预期 <code>{JSON.stringify(test.expected)}</code>
                            实际 <code>{JSON.stringify(test.actual)}</code>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          {preview && (
            <section ref={previewPanel} className="script-preview" aria-label="实时试跑">
              <div className="script-preview-heading">
                <h4>试跑结果</h4>
                <span>快照 #{preview.sequence}</span>
              </div>
              <div className="script-preview-columns">
                <PreviewColumn name={versionName(preview.active)} decision={preview.current} />
                <PreviewColumn name="当前草稿" decision={preview.draft} />
              </div>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

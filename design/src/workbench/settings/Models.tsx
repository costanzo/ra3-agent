import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBots } from '@/workbench/bots/store';
import { modelError, presets, protocols, useSettings, type Model } from './store';

function ModelEditor({ initial, close }: { initial: Model; close: () => void }) {
  const models = useSettings(state => state.models);
  const [draft, edit] = useState(initial);
  const [feedback, report] = useState('');
  const preset =
    Object.entries(presets).find(
      ([, item]) => item.protocol === draft.protocol && draft.endpoint === item.endpoint,
    )?.[0] ?? '自定义';

  function check(save: boolean) {
    const error = modelError(draft, models);
    if (error) return report(error);
    if (!save) return report('格式检查通过，未连接模型服务。');
    const entry = {
      ...draft,
      id: initial.id || crypto.randomUUID(),
      name: draft.name.trim(),
      model: draft.model.trim(),
      endpoint: draft.endpoint.trim(),
    };
    useSettings.setState({
      models: initial.id ? models.map(item => (item.id === initial.id ? entry : item)) : [...models, entry],
    });
    close();
  }

  return (
    <form
      className="grid gap-4 py-5 sm:grid-cols-2"
      autoComplete="off"
      onChange={() => report('')}
      onSubmit={event => {
        event.preventDefault();
        check(true);
      }}
    >
      <h2 className="col-span-full text-lg font-semibold">{initial.id ? '编辑模型' : '添加模型'}</h2>
      <label className="grid min-w-0 gap-2">
        名称
        <input
          className="field"
          required
          maxLength={40}
          value={draft.name}
          onChange={event => edit({ ...draft, name: event.target.value })}
        />
      </label>
      <label className="grid min-w-0 gap-2">
        模型 ID
        <input
          className="field"
          required
          maxLength={120}
          value={draft.model}
          onChange={event => edit({ ...draft, model: event.target.value })}
        />
      </label>
      <label className="grid min-w-0 gap-2">
        服务商
        <select
          className="field"
          value={preset}
          onChange={event => edit({ ...draft, ...presets[event.target.value as keyof typeof presets] })}
        >
          {Object.keys(presets).map(key => (
            <option key={key}>{key}</option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-2">
        接口协议
        <select
          className="field"
          value={draft.protocol}
          onChange={event => edit({ ...draft, protocol: event.target.value as Model['protocol'], endpoint: '' })}
        >
          {Object.entries(protocols).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="col-span-full grid min-w-0 gap-2">
        接口地址
        <input
          className="field"
          required
          type="url"
          value={draft.endpoint}
          onChange={event => edit({ ...draft, endpoint: event.target.value })}
        />
      </label>
      <label className="col-span-full grid gap-2">
        API 密钥
        <input className="field" disabled placeholder="原型不接收密钥" />
      </label>
      <div className="col-span-full flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" onClick={() => check(false)}>
          模拟测试
        </Button>
        <Button variant="ghost" onClick={close}>
          取消
        </Button>
        <Button type="submit">保存模型</Button>
      </div>
      {feedback && (
        <p role="status" className="col-span-full text-right">
          {feedback}
        </p>
      )}
    </form>
  );
}

export function Models() {
  const { models, advisorModelId } = useSettings();
  const bots = useBots(state => state.bots);
  const [editing, open] = useState<Model | null>(null);
  const [confirm, ask] = useState('');

  return (
    <>
      <label className="row">
        战局参谋
        <select
          className="field max-w-full truncate"
          value={advisorModelId}
          onChange={event => {
            useSettings.setState({ advisorModelId: event.target.value });
            ask('');
          }}
        >
          <option value="">仅本地提醒</option>
          {models.map(item => (
            <option value={item.id} key={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      {editing ? (
        <ModelEditor initial={editing} close={() => open(null)} />
      ) : (
        <>
          <div className="row">
            <h2 className="text-base font-semibold">模型配置</h2>
            <Button
              size="sm"
              onClick={() => {
                ask('');
                open({ id: '', name: '', model: '', ...presets.OpenAI });
              }}
            >
              <Plus aria-hidden />
              添加模型
            </Button>
          </div>
          {models.length === 0 && <p className="subtle py-4">添加模型后，可供战局参谋和机器人方案选择。</p>}
          {models.map(item => {
            const inUse =
              item.id === advisorModelId || bots.some(bot => bot.profiles.some(profile => profile.modelId === item.id));
            return (
              <div className="row" key={item.id}>
                <div className="min-w-0 wrap-anywhere">
                  <h3 className="font-medium">{item.name}</h3>
                  <p className="subtle mt-1">
                    {item.model} · {protocols[item.protocol]}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {confirm === item.id ? (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => ask('')}>
                        取消
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          useSettings.setState({ models: models.filter(model => model.id !== item.id) });
                          ask('');
                        }}
                      >
                        确认移除
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          ask('');
                          open(item);
                        }}
                      >
                        编辑
                      </Button>
                      {inUse ? (
                        <span className="subtle px-3">使用中</span>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => ask(item.id)}>
                          移除
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </>
      )}
    </>
  );
}

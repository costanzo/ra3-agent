import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  strategyScriptChannels,
  type ScriptActivation,
  type ScriptActivationResult,
  type ScriptPreview,
  type ScriptSaveResult,
} from '../../strategy-script';
import type { AgentRuntime } from '@runtime/core/runtime';
import type { Frame } from '@runtime/core/contracts';
import { isScriptDraft, scriptError, type ScriptLibrary } from './library';
import { isRecord } from './program';

function readActivation(value: unknown): ScriptActivation | undefined {
  if (
    !isRecord(value) ||
    typeof value.matchId !== 'string' ||
    typeof value.revision !== 'number' ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    (value.action !== 'activate' && value.action !== 'revert' && value.action !== 'builtin')
  )
    return;
  if (value.action === 'activate' && typeof value.versionId !== 'string') return;
  return {
    matchId: value.matchId,
    revision: value.revision,
    action: value.action,
    versionId: typeof value.versionId === 'string' ? value.versionId : undefined,
  };
}

function failure(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function registerScriptHandlers(
  library: ScriptLibrary,
  agent: AgentRuntime,
  authorized: (event: IpcMainInvokeEvent) => boolean,
  readFrame: () => Frame,
) {
  ipcMain.handle(strategyScriptChannels.library, event => {
    if (!authorized(event)) throw new Error('无权读取策略脚本库');
    return library.snapshot();
  });

  ipcMain.handle(strategyScriptChannels.validate, async (event, draft: unknown) => {
    if (!authorized(event) || !isScriptDraft(draft)) return scriptError('脚本草稿无效');
    return (await library.compile(draft)).validation;
  });

  ipcMain.handle(strategyScriptChannels.save, async (event, draft: unknown): Promise<ScriptSaveResult> => {
    if (!authorized(event) || !isScriptDraft(draft)) return { ok: false, validation: scriptError('脚本草稿无效') };
    try {
      return await library.save(draft);
    } catch {
      return { ok: false, validation: scriptError('无法保存到策略脚本库') };
    }
  });

  ipcMain.handle(
    strategyScriptChannels.preview,
    async (event, draft: unknown, matchId: unknown): Promise<ScriptPreview> => {
      if (!authorized(event) || !isScriptDraft(draft) || typeof matchId !== 'string')
        return { ok: false, reason: '试跑请求无效' };
      const { program, validation } = await library.compile(draft);
      if (!program) return { ok: false, reason: '请先修正验证失败的内容', validation };
      const frame = readFrame();
      if (!frame.world || frame.matchId !== matchId) return { ok: false, reason: '等待当前对局的有效快照' };
      const result = await agent.previewReinforcement(matchId, input => library.evaluateDraft(program, input));
      const latest = readFrame();
      if (result.ok && (latest.matchId !== matchId || latest.world?.sequence !== result.sequence)) {
        return { ok: false, reason: '试跑期间对局快照已更新，请重试' };
      }
      return result;
    },
  );

  ipcMain.handle(strategyScriptChannels.activate, async (event, value: unknown): Promise<ScriptActivationResult> => {
    const request = authorized(event) ? readActivation(value) : undefined;
    if (!request) return { ok: false, reason: '脚本切换请求无效' };
    try {
      const script =
        request.action === 'activate' && request.versionId ? await library.prepare(request.versionId) : null;
      if (!authorized(event)) return { ok: false, reason: '策略编辑器已关闭' };
      agent.receive(readFrame());
      return agent.setReinforcementScript(request, script);
    } catch (error) {
      return { ok: false, reason: failure(error, '无法切换脚本版本') };
    }
  });

  ipcMain.handle(strategyScriptChannels.preset, async (event, id: unknown): Promise<ScriptActivationResult> => {
    if (!authorized(event) || !(id === null || typeof id === 'string'))
      return { ok: false, reason: '默认脚本请求无效' };
    try {
      return await library.setPreset(id);
    } catch (error) {
      return { ok: false, reason: failure(error, '无法保存默认脚本') };
    }
  });
}

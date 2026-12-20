import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const protocols = {
  responses: 'Responses API',
  'chat-completions': 'Chat Completions',
  anthropic: 'Anthropic Messages',
};

export type Model = {
  id: string;
  name: string;
  protocol: keyof typeof protocols;
  endpoint: string;
  model: string;
};

export const presets = {
  OpenAI: { protocol: 'responses', endpoint: 'https://api.openai.com/v1/responses' },
  DeepSeek: { protocol: 'chat-completions', endpoint: 'https://api.deepseek.com/chat/completions' },
  Anthropic: { protocol: 'anthropic', endpoint: 'https://api.anthropic.com/v1/messages' },
  本地服务: { protocol: 'chat-completions', endpoint: 'http://127.0.0.1:11434/v1/chat/completions' },
  自定义: { protocol: 'responses', endpoint: '' },
} as const;

export function modelError(draft: Model, existing: Model[]) {
  if (!draft.name.trim() || !draft.model.trim()) return '请填写名称和模型 ID。';
  if (existing.some(item => item.id !== draft.id && item.name === draft.name.trim()))
    return '名称已存在，请换一个名称。';
  const url = URL.parse(draft.endpoint);
  if (!url || !['https:', 'http:'].includes(url.protocol)) return '请填写完整的 HTTP 或 HTTPS 地址。';
  if (url.username || url.password || url.search || url.hash) return '请使用不含凭据、参数和片段的接口地址。';
  return '';
}

type Settings = {
  theme: 'light' | 'dark' | 'system';
  sidebarCollapsed: boolean;
  launchOnStartup: boolean;
  minimizeToTray: boolean;
  gamePath: string;
  backgroundSound: boolean;
  logLevel: string;
  dataPath: string;
  models: Model[];
  advisorModelId: string;
};

export const useSettings = create<Settings>()(
  persist<Settings>(
    () => ({
      theme: 'dark',
      sidebarCollapsed: false,
      launchOnStartup: false,
      minimizeToTray: true,
      gamePath: '',
      backgroundSound: true,
      logLevel: 'info',
      dataPath: '~/.ra3-agent',
      models: [{ id: 'sample', name: '本地模型', model: 'demo-model', ...presets.本地服务 }],
      advisorModelId: '',
    }),
    { name: 'ra3-design-settings' },
  ),
);

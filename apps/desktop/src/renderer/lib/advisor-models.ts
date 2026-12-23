import { advisorOutput, type LlmConfig } from '../../advisor-api';

export const paths: Record<LlmConfig['protocol'], string> = {
  responses: '/v1/responses',
  'chat-completions': '/v1/chat/completions',
  anthropic: '/v1/messages',
};

type Provider = Pick<LlmConfig, 'protocol' | 'endpoint'> & { name: string; models: string[] };

export const providers: Provider[] = [
  {
    name: 'OpenAI',
    protocol: 'responses',
    endpoint: 'https://api.openai.com/v1/responses',
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-5.4-mini', 'gpt-4.1-mini'],
  },
  {
    name: 'DeepSeek',
    protocol: 'chat-completions',
    endpoint: 'https://api.deepseek.com/chat/completions',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    name: 'Claude',
    protocol: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-fable-5-2'],
  },
];

// Older profiles may have different model IDs or protocols. Keep those editable as custom services.
export function providerFor(config: LlmConfig) {
  return providers.find(
    p => p.protocol === config.protocol && p.endpoint === config.endpoint && p.models.includes(config.model),
  );
}

export function defaultConfig(provider?: Provider): LlmConfig {
  const protocol = provider?.protocol ?? 'responses';
  return {
    protocol,
    endpoint: provider?.endpoint ?? '',
    model: provider?.models[0] ?? '',
    output: advisorOutput(protocol),
  };
}

export function switchProtocol(config: LlmConfig, protocol: LlmConfig['protocol']): LlmConfig {
  const path = paths[config.protocol];
  let { endpoint } = config;
  if (
    providers.some(p => p.endpoint === endpoint && p.protocol !== protocol) ||
    (endpoint.startsWith('https://api.openai.com/') && protocol === 'anthropic')
  ) {
    endpoint = '';
  } else if (endpoint.endsWith(path)) {
    endpoint = endpoint.slice(0, -path.length) + paths[protocol];
  }
  return { ...config, protocol, endpoint, output: advisorOutput(protocol) };
}

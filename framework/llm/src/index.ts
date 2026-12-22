import { adapters } from './adapters';
import {
  LlmError,
  record,
  type LlmClient,
  type LlmConfig,
  type LlmConfigInput,
  type LlmRequest,
  type LlmResponse,
} from './contracts';

export {
  LlmError,
  type LlmErrorCode,
  type LlmClient,
  type LlmConfig,
  type LlmRequest,
  type LlmResponse,
  type LlmConfigInput,
  type Message,
  type Output,
} from './contracts';

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8000;

function loopback(url: URL) {
  // URL has canonicalized IPv4 and IPv6 before this check.
  return url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
}

function modelName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(value);
}

export function validateConfig(config: unknown): LlmConfig {
  if (!record(config) || Object.keys(config).some(k => !['protocol', 'endpoint', 'model', 'output'].includes(k))) {
    throw new LlmError('invalid_request');
  }
  const { protocol = 'responses', output } = config;
  const endpoint = typeof config.endpoint === 'string' ? config.endpoint.trim() : '';
  const model = typeof config.model === 'string' ? config.model.trim() : '';
  if (
    (protocol !== 'responses' && protocol !== 'chat-completions' && protocol !== 'anthropic') ||
    (output !== 'text' && output !== 'json' && output !== 'schema') ||
    !modelName(model) ||
    endpoint.length > 2048 ||
    !/^https?:\/\/[^/]/i.test(endpoint) ||
    /[\\?#@\s\x00-\x1f\x7f]/.test(endpoint)
  ) {
    throw new LlmError('invalid_request');
  }
  const url = URL.parse(endpoint);
  if (!url || url.username || url.password || (url.protocol !== 'https:' && !loopback(url)) || url.port === '0') {
    throw new LlmError('invalid_request');
  }
  if (!adapters[protocol].outputs.includes(output)) throw new LlmError('unsupported');
  return { protocol, endpoint: url.href, model, output };
}

function encode(config: LlmConfig, request: LlmRequest): string {
  if (
    !Array.isArray(request?.messages) ||
    !request.messages.length ||
    request.messages.some(
      m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.text !== 'string' || !m.text.trim(),
    ) ||
    !request.messages.some(m => m.role === 'user') ||
    !Number.isSafeInteger(request.maxOutputTokens) ||
    request.maxOutputTokens < 1 ||
    !['text', 'json', 'schema'].includes(request.output?.kind) ||
    (request.output.kind === 'schema' && !record(request.output.schema))
  )
    throw new LlmError('invalid_request');
  if (request.output.kind !== 'text' && request.output.kind !== config.output) throw new LlmError('unsupported');
  const params = adapters[config.protocol].body(request);
  let body: string;
  try {
    body = JSON.stringify({ model: config.model, ...params });
  } catch {
    throw new LlmError('invalid_request');
  }
  if (Buffer.byteLength(body) > MAX_BYTES) throw new LlmError('invalid_request');
  return body;
}

function httpError({ status, headers }: Response) {
  const code =
    status === 401 || status === 403
      ? 'auth'
      : status === 429
        ? 'rate_limit'
        : status === 408 || status === 504
          ? 'timeout'
          : status >= 500
            ? 'unavailable'
            : 'invalid_request';
  const wait = headers.get('retry-after');
  if (!wait) return new LlmError(code);
  const ms = /^\d+$/.test(wait) ? Number(wait) * 1000 : /^[a-z]{3}, /i.test(wait) ? Date.parse(wait) - Date.now() : NaN;
  return new LlmError(code, Number.isSafeInteger(ms) ? Math.max(0, ms) : undefined);
}

async function decode(config: LlmConfig, response: Response): Promise<LlmResponse> {
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw response.ok ? new LlmError('invalid_response') : httpError(response);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new LlmError('invalid_response');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new LlmError('invalid_response');
    }
    chunks.push(value);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  } catch {
    throw new LlmError('invalid_response');
  }
  if (!record(raw) || raw.error || (raw.model !== undefined && !modelName(raw.model)))
    throw new LlmError('invalid_response');
  const result = adapters[config.protocol].parse(raw);
  if (result.finish === 'stop' && !result.text.trim()) throw new LlmError('invalid_response');
  return { ...result, model: raw.model ?? config.model };
}

/** Each call sends one request. Retry and model selection belong to the caller. */
export function createLlmClient(input: LlmConfigInput, apiKey?: string): LlmClient {
  const config = validateConfig(input);
  if (
    (!apiKey && !loopback(new URL(config.endpoint))) ||
    (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(apiKey)))
  )
    throw new LlmError('auth');
  const headers = { 'content-type': 'application/json', ...adapters[config.protocol].headers(apiKey) };
  return {
    outputs: Object.freeze(config.output === 'text' ? (['text'] as const) : ([config.output, 'text'] as const)),
    async generate(request, signal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
      try {
        deadline.throwIfAborted();
        const body = encode(config, request);
        const response = await fetch(config.endpoint, {
          method: 'POST',
          body,
          headers,
          redirect: 'manual',
          signal: deadline,
        });
        const result = await decode(config, response);
        deadline.throwIfAborted();
        return result;
      } catch (error) {
        if (deadline.aborted) throw new LlmError(deadline.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
        if (error instanceof LlmError) throw error;
        throw new LlmError('unavailable');
      }
    },
  };
}

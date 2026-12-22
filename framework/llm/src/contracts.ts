export type Message = { role: 'system' | 'user' | 'assistant'; text: string };
export type Output = { kind: 'text' } | { kind: 'json' } | { kind: 'schema'; schema: object };

export interface LlmConfig {
  protocol: 'responses' | 'chat-completions' | 'anthropic';
  /** Full POST URL. A credential is bound to this URL when constructing the client. */
  endpoint: string;
  model: string;
  output: Output['kind'];
}

/** An omitted protocol selects Responses. Stored profiles always contain the resolved protocol. */
export type LlmConfigInput = Omit<LlmConfig, 'protocol'> & { protocol?: LlmConfig['protocol'] };

export interface LlmRequest {
  messages: readonly Message[];
  output: Output;
  maxOutputTokens: number;
}

export interface LlmResponse {
  text: string;
  model: string;
  finish: 'stop' | 'length' | 'refused' | 'other';
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface LlmClient {
  readonly outputs: readonly Output['kind'][];
  generate(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse>;
}

export type LlmErrorCode =
  | 'auth'
  | 'invalid_request'
  | 'unsupported'
  | 'rate_limit'
  | 'unavailable'
  | 'timeout'
  | 'cancelled'
  | 'invalid_response';

// Never propagate an upstream error body, URL, prompt, header or exception cause.
export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    readonly retryAfterMs?: number,
  ) {
    super(code);
    this.name = 'LlmError';
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

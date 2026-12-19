import { LlmError, record, type LlmConfig, type LlmRequest, type LlmResponse } from './contracts';

interface Adapter {
  outputs: readonly LlmConfig['output'][];
  headers(key?: string): Record<string, string>;
  body(request: LlmRequest): object;
  parse(response: Record<string, unknown>): Pick<LlmResponse, 'text' | 'finish' | 'usage'>;
}

function usage(raw: unknown, input: string, output: string): Pick<LlmResponse, 'usage'> {
  if (!record(raw)) return {};
  const counts: LlmResponse['usage'] = {};
  for (const [key, name] of [[input, 'inputTokens'], [output, 'outputTokens']] as const) {
    const n = raw[key];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) counts[name] = n;
  }
  return Object.keys(counts).length ? { usage: counts } : {};
}

const chat: Adapter = {
  outputs: ['text', 'json', 'schema'],
  headers: key => ({ ...(key && { authorization: 'Bearer ' + key }) }),
  body({ messages, output, maxOutputTokens }) {
    return {
      messages: messages.map(({ role, text }) => ({ role, content: text })),
      max_tokens: maxOutputTokens,
      response_format: output.kind === 'schema'
        ? { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: output.schema } }
        : output.kind === 'json' ? { type: 'json_object' } : undefined,
    };
  },
  parse({ choices, usage: raw }) {
    const first = Array.isArray(choices) && choices[0];
    if (!record(first) || !record(first.message) || typeof first.finish_reason !== 'string') {
      throw new LlmError('invalid_response');
    }
    const { message, finish_reason: reason } = first;
    const finish = message.refusal || reason === 'content_filter' || reason === 'refusal' ? 'refused'
      : reason === 'stop' ? 'stop' : reason === 'length' ? 'length' : 'other';
    if ((message.role !== undefined && message.role !== 'assistant')
      || (message.content != null && typeof message.content !== 'string')) throw new LlmError('invalid_response');
    return { text: finish === 'refused' ? '' : message.content ?? '', finish, ...usage(raw, 'prompt_tokens', 'completion_tokens') };
  },
};

const anthropic: Adapter = {
  outputs: ['text', 'schema'],
  headers: key => ({ 'anthropic-version': '2023-06-01', ...(key && { 'x-api-key': key }) }),
  body({ messages, output, maxOutputTokens }) {
    // Messages supports a leading system prompt only. Moving later instructions would change their meaning.
    const start = messages.findIndex(message => message.role !== 'system');
    const dialog = messages.slice(start);
    if (dialog.some(message => message.role === 'system')) throw new LlmError('unsupported');
    return {
      system: start ? messages.slice(0, start).map(message => message.text).join('\n\n') : undefined,
      messages: dialog.map(({ role, text }) => ({ role, content: text })),
      max_tokens: maxOutputTokens,
      output_config: output.kind === 'schema' ? { format: { type: 'json_schema', schema: output.schema } } : undefined,
    };
  },
  parse({ content, stop_reason: reason, usage: raw, role }) {
    if ((role !== undefined && role !== 'assistant') || !Array.isArray(content)
      || typeof reason !== 'string') throw new LlmError('invalid_response');
    const finish = reason === 'refusal' ? 'refused'
      : reason === 'end_turn' || reason === 'stop_sequence' ? 'stop'
      : reason === 'max_tokens' || reason === 'model_context_window_exceeded' ? 'length' : 'other';
    let text = '';
    for (const block of content) {
      if (!record(block) || typeof block.type !== 'string') throw new LlmError('invalid_response');
      if (block.type === 'text') {
        if (typeof block.text !== 'string') throw new LlmError('invalid_response');
        text += block.text;
      }
    }
    return { text: finish === 'refused' ? '' : text, finish, ...usage(raw, 'input_tokens', 'output_tokens') };
  },
};

export const adapters: Record<LlmConfig['protocol'], Adapter> = {
  'chat-completions': chat, anthropic,
};

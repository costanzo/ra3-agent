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
  for (const [key, name] of [
    [input, 'inputTokens'],
    [output, 'outputTokens'],
  ] as const) {
    const n = raw[key];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) counts[name] = n;
  }
  return Object.keys(counts).length ? { usage: counts } : {};
}

const bearer: Adapter['headers'] = key => ({ ...(key && { authorization: 'Bearer ' + key }) });

const responses: Adapter = {
  outputs: ['text', 'json', 'schema'],
  headers: bearer,
  body({ messages, output, maxOutputTokens }) {
    const format =
      output.kind === 'schema'
        ? { type: 'json_schema', name: 'response', strict: true, schema: output.schema }
        : output.kind === 'json'
          ? { type: 'json_object' }
          : undefined;
    return {
      input: messages.map(({ role, text }) => ({ role, content: text })),
      max_output_tokens: maxOutputTokens,
      store: false,
      text: format && { format },
    };
  },
  parse({ status, output, incomplete_details: details, usage: raw }) {
    if (
      (status !== 'completed' && status !== 'incomplete') ||
      !Array.isArray(output) ||
      (details != null && (status !== 'incomplete' || !record(details)))
    )
      throw new LlmError('invalid_response');
    const reason = record(details) ? details.reason : undefined;
    let finish: LlmResponse['finish'] =
      status === 'completed'
        ? 'stop'
        : reason === 'max_output_tokens'
          ? 'length'
          : reason === 'content_filter'
            ? 'refused'
            : 'other';
    let text = '';
    // The REST envelope can interleave reasoning, progress updates and final answer blocks.
    for (const item of output) {
      if (!record(item) || typeof item.type !== 'string') throw new LlmError('invalid_response');
      if (item.type === 'reasoning') continue;
      if (item.type !== 'message') {
        if (finish === 'stop') finish = 'other';
        continue;
      }
      if (
        (item.role !== undefined && item.role !== 'assistant') ||
        !Array.isArray(item.content) ||
        (item.status !== undefined &&
          item.status !== 'completed' &&
          !(status === 'incomplete' && item.status === 'incomplete'))
      )
        throw new LlmError('invalid_response');
      for (const block of item.content) {
        if (!record(block)) throw new LlmError('invalid_response');
        if (block.type === 'refusal') finish = 'refused';
        else if (block.type === 'output_text' && typeof block.text === 'string') {
          if (item.phase !== 'commentary') text += block.text;
        } else throw new LlmError('invalid_response');
      }
    }
    return { text: finish === 'refused' ? '' : text, finish, ...usage(raw, 'input_tokens', 'output_tokens') };
  },
};

const chat: Adapter = {
  outputs: ['text', 'json', 'schema'],
  headers: bearer,
  body({ messages, output, maxOutputTokens }) {
    return {
      messages: messages.map(({ role, text }) => ({ role, content: text })),
      max_tokens: maxOutputTokens,
      response_format:
        output.kind === 'schema'
          ? { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: output.schema } }
          : output.kind === 'json'
            ? { type: 'json_object' }
            : undefined,
    };
  },
  parse({ choices, usage: raw }) {
    const first = Array.isArray(choices) && choices[0];
    if (!record(first) || !record(first.message) || typeof first.finish_reason !== 'string') {
      throw new LlmError('invalid_response');
    }
    const { message, finish_reason: reason } = first;
    const finish =
      message.refusal || reason === 'content_filter' || reason === 'refusal'
        ? 'refused'
        : reason === 'stop'
          ? 'stop'
          : reason === 'length'
            ? 'length'
            : 'other';
    if (
      (message.role !== undefined && message.role !== 'assistant') ||
      (message.content != null && typeof message.content !== 'string')
    )
      throw new LlmError('invalid_response');
    return {
      text: finish === 'refused' ? '' : (message.content ?? ''),
      finish,
      ...usage(raw, 'prompt_tokens', 'completion_tokens'),
    };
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
      system: start
        ? messages
            .slice(0, start)
            .map(message => message.text)
            .join('\n\n')
        : undefined,
      messages: dialog.map(({ role, text }) => ({ role, content: text })),
      max_tokens: maxOutputTokens,
      output_config: output.kind === 'schema' ? { format: { type: 'json_schema', schema: output.schema } } : undefined,
    };
  },
  parse({ content, stop_reason: reason, usage: raw, role }) {
    if ((role !== undefined && role !== 'assistant') || !Array.isArray(content) || typeof reason !== 'string')
      throw new LlmError('invalid_response');
    const finish =
      reason === 'refusal'
        ? 'refused'
        : reason === 'end_turn' || reason === 'stop_sequence'
          ? 'stop'
          : reason === 'max_tokens' || reason === 'model_context_window_exceeded'
            ? 'length'
            : 'other';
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
  responses,
  'chat-completions': chat,
  anthropic,
};

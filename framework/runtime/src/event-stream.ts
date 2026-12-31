// The local launcher emits a comment after one second without data. A comment
// keeps the connection alive but must never become a decision or refresh a sample.
const IDLE_TIMEOUT_MS = 3500;
const MAX_EVENT_CHARS = 8 * 1024 * 1024;

export async function readEventStream(
  url: string,
  controller: AbortController,
  initialTimeoutMs: number,
  receive: (name: string, data: unknown) => Promise<void>,
  heartbeat: () => void,
): Promise<'unsupported' | 'closed'> {
  const { signal } = controller;
  let timeout = setTimeout(() => controller.abort(), initialTimeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'text/event-stream' },
      redirect: 'error',
      signal,
    });
    if (response.status === 404 || response.status === 405) {
      await response.body?.cancel();
      return 'unsupported';
    }
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (response.status !== 200 || type !== 'text/event-stream' || !response.body) {
      throw new Error('Unexpected bridge event stream');
    }

    const reader = response.body.getReader();
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let initialized = false;
      let pending = '';
      let name = '';
      let data = '';
      while (!signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done || signal.aborted) break;
        // Both UTF-8 characters and CRLF pairs may cross HTTP chunk boundaries.
        const lines = (pending + decoder.decode(chunk.value, { stream: true })).split(/\r\n|\n|\r(?!$)/);
        pending = lines.pop()!;
        for (const line of lines) {
          if (signal.aborted) break;
          if (line === '') {
            if (data) {
              const value = JSON.parse(data);
              if (initialized) timeout.refresh();
              else {
                clearTimeout(timeout);
                timeout = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
              }
              await receive(name, value);
              initialized = true;
            }
            name = data = '';
          } else if (line.startsWith(':')) {
            if (initialized) {
              timeout.refresh();
              heartbeat();
            }
          } else if (line.startsWith('event:')) {
            name = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            data += line.slice(5) + '\n';
          }
          if (name.length + data.length > MAX_EVENT_CHARS) throw new Error('Bridge event too large');
        }
        if (pending.length > MAX_EVENT_CHARS) throw new Error('Bridge event line too large');
      }
      return 'closed';
    } finally {
      signal.removeEventListener('abort', cancel);
      cancel();
    }
  } finally {
    clearTimeout(timeout);
  }
}

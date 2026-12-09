import type { ConversationMessage } from '../conversation.js';
import { ChatTransportError, readChatError } from './chat-events.js';

/** 按接收顺序交付解码后的原始 SSE 文本片段。 */
export async function* streamChat(
  messages: readonly ConversationMessage[],
  signal?: AbortSignal,
): AsyncGenerator<string, void, void> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
    signal,
  });

  if (!response.ok) {
    const data: unknown = await response.json().catch(() => undefined);
    signal?.throwIfAborted();
    const error = readChatError(data);
    throw new ChatTransportError(
      'http',
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `The streaming request failed (HTTP ${response.status}).`,
      response.status,
    );
  }

  const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (!response.body || mediaType !== 'text/event-stream') {
    void response.body?.cancel().catch(() => {});
    throw new ChatTransportError(
      'protocol',
      !response.body ? 'MISSING_RESPONSE_BODY' : 'INVALID_CONTENT_TYPE',
      !response.body
        ? 'The streaming response has no body.'
        : 'Expected a text/event-stream response.',
    );
  }

  const reader = response.body.getReader();
  // 取消可能发生在 yield 暂停期间，直接释放 Reader，避免等待消费者恢复。
  let released = false;
  const releaseReader = (cancel: boolean) => {
    if (released) return;
    released = true;
    signal?.removeEventListener('abort', onAbort);
    if (cancel) void reader.cancel().catch(() => {});
    reader.releaseLock();
  };
  const onAbort = () => releaseReader(true);
  signal?.addEventListener('abort', onAbort, { once: true });

  const decoder = new TextDecoder('utf-8');

  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();

      if (done) {
        releaseReader(false);
        const tail = decoder.decode();
        if (tail.length > 0) yield tail;
        return;
      }

      // 保留不完整的 UTF-8 字节序列，等待下一次读取补齐。
      const text = decoder.decode(value, { stream: true });
      if (text.length > 0) yield text;
    }
  } finally {
    releaseReader(true);
  }
}

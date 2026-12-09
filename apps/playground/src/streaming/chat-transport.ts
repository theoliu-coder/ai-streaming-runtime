import type { ConversationMessage } from '../conversation.js';
import { ChatTransportError, parseChatEvent, type ChatStreamEvent } from './chat-events.js';
import { SSEParser } from './sse-parser.js';
import { streamChat } from './stream-chat.js';

export { ChatTransportError } from './chat-events.js';

export interface ChatTransportOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type ChatTransportEvent = Exclude<ChatStreamEvent, { event: 'error' }>;

/** 依次交付正文增量和一个完成事件，失败时抛出 ChatTransportError。 */
export async function* streamChatEvents(
  messages: readonly ConversationMessage[],
  { signal, timeoutMs = 130_000 }: ChatTransportOptions = {},
): AsyncGenerator<ChatTransportEvent, void, void> {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError('The chat timeout must be a positive integer within the timer range.');
  }

  const controller = new AbortController();
  const parser = new SSEParser();
  let done: Extract<ChatTransportEvent, { event: 'done' }> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    parser.finish();
  };

  // 生成器可能停在 yield，取消时立即清理计时器和解析状态。
  const abort = (error: ChatTransportError) => {
    cleanup();
    controller.abort(error);
  };
  const onAbort = () =>
    abort(
      new ChatTransportError(
        'cancelled',
        'REQUEST_CANCELLED',
        'The chat request was cancelled.',
        undefined,
        { cause: signal?.reason },
      ),
    );

  if (signal?.aborted) onAbort();
  else {
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      abort(new ChatTransportError('timeout', 'REQUEST_TIMEOUT', 'The chat request timed out.'));
    }, timeoutMs);
  }

  try {
    controller.signal.throwIfAborted();
    for await (const text of streamChat(messages, controller.signal)) {
      for (const frame of parser.push(text)) {
        controller.signal.throwIfAborted();
        const event = parseChatEvent(frame);
        if (event.event === 'error') {
          throw new ChatTransportError('server', event.data.error.code, event.data.error.message);
        }
        if (event.event === 'done') {
          done = event;
          break;
        }
        yield event;
      }

      // 首个终止事件决定结果，关闭上游读取并忽略同批或后续帧。
      if (done) break;
    }

    controller.signal.throwIfAborted();
    if (!done) {
      throw new ChatTransportError(
        'protocol',
        'STREAM_INTERRUPTED',
        'The chat stream ended before a done event.',
      );
    }
  } catch (cause) {
    controller.signal.throwIfAborted();
    if (cause instanceof ChatTransportError) throw cause;
    throw new ChatTransportError(
      'network',
      'NETWORK_ERROR',
      'The chat request could not be completed.',
      undefined,
      { cause },
    );
  } finally {
    cleanup();
  }

  // 先释放资源，再交付完成事件，调用方无需再读取一次才能触发清理。
  yield done;
}

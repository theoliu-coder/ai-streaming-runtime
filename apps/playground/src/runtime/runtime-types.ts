import type { ConversationMessage } from '../conversation.js';
import type { ChatTransportEvent } from '../streaming/chat-transport.js';

export type CompletionData = Extract<ChatTransportEvent, { event: 'done' }>['data'];

// 保留原始 Error 实例，具体传输层仍可携带错误码和分类。
export type RuntimeError = Error;

/** 接收运行时持有的取消信号；传输失败通过迭代抛错。 */
export type RuntimeTransport = (
  messages: readonly ConversationMessage[],
  options: { signal: AbortSignal },
) => AsyncIterable<ChatTransportEvent>;

/** 复用传输层的增量与完成事件，补充由运行时产生的生命周期事件。 */
export type RuntimeEvent =
  | ChatTransportEvent
  | { event: 'start' }
  | { event: 'cancelled' }
  | { event: 'failed'; error: RuntimeError };

/** 单次任务的快照，取消或失败时仍可保留部分文本。 */
export type RuntimeState = { readonly text: string } & (
  | {
      readonly status: 'idle' | 'connecting' | 'streaming' | 'cancelled';
      readonly completion: null;
      readonly error: null;
    }
  | {
      readonly status: 'completed';
      readonly completion: CompletionData;
      readonly error: null;
    }
  | {
      readonly status: 'failed';
      readonly completion: null;
      readonly error: RuntimeError;
    }
);

export type RuntimeStatus = RuntimeState['status'];

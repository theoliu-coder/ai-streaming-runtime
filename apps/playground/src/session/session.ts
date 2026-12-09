import { createRuntime } from '../runtime/runtime.js';
import { createRuntimeSubscriptions } from '../runtime/runtime-subscriptions.js';
import type { RuntimeTransport } from '../runtime/runtime-types.js';
import { buildConversationContext, createMessagePair, updateAssistantMessage } from './messages.js';
import type { ChatSession, MessageId, RequestId, SessionId } from './session-types.js';

export function createSession(id: SessionId, transport: RuntimeTransport) {
  const runtime = createRuntime(transport);
  const subscriptions = createRuntimeSubscriptions<ChatSession>();
  let state: ChatSession = { id, messages: [] };
  let active: { messageId: MessageId; requestId: RequestId } | null = null;
  let turn = 0;
  let disposed = false;

  runtime.subscribe((snapshot) => {
    if (!active || snapshot.status === 'idle') return;

    // connecting 时占位已提交。首次通知由 Runtime 发出，此时取消已可生效。
    if (snapshot.status !== 'connecting') {
      const messages = updateAssistantMessage(state.messages, active, snapshot);
      if (messages === state.messages) return;
      state = { ...state, messages };
      if (snapshot.status !== 'streaming') active = null;
    }

    const next = state;
    if (!disposed) subscriptions.notify(next, () => !disposed && state === next);
  });

  /** 输入或上下文无效时拒绝。已启动任务的结果通过会话快照交付。 */
  async function send(prompt: string): Promise<void> {
    if (disposed || active) return;

    const text = prompt.trim();
    if (!text || text.length > 4000) {
      throw new RangeError('A non-empty prompt of at most 4000 characters is required.');
    }

    const requestId = `${id}:${turn + 1}`;
    const pair = createMessagePair(text, {
      userId: `${requestId}:user`,
      assistantId: `${requestId}:assistant`,
      requestId,
    });
    const context = buildConversationContext(state.messages, pair[0]);

    turn++;
    active = { messageId: pair[1].id, requestId };
    state = { ...state, messages: [...state.messages, ...pair] };
    await runtime.start(context);
  }

  function getState(): ChatSession {
    return state;
  }

  function subscribe(subscriber: (state: ChatSession) => void): () => void {
    return disposed ? () => {} : subscriptions.subscribe(subscriber);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    subscriptions.clear();
    // 先投影最终取消状态，再销毁 Runtime 的内部订阅。
    runtime.cancel();
    runtime.dispose();
  }

  return { send, cancel: runtime.cancel, getState, subscribe, dispose };
}

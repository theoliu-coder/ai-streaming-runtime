import type { ConversationMessage } from '../conversation.js';
import type { RuntimeState } from '../runtime/runtime-types.js';
import type { ChatMessage, MessageId, RequestId } from './session-types.js';

type UserMessage = Extract<ChatMessage, { role: 'user' }>;
type AssistantMessage = Extract<ChatMessage, { role: 'assistant' }>;

function isReplyState(
  state: RuntimeState,
): state is RuntimeState & { status: AssistantMessage['status'] } {
  return state.status !== 'idle';
}

/** 调用方分配唯一标识，并按用户、助手顺序追加这对消息。 */
export function createMessagePair(
  text: string,
  ids: { userId: MessageId; assistantId: MessageId; requestId: RequestId },
): readonly [UserMessage, AssistantMessage] {
  return [
    { id: ids.userId, role: 'user', text },
    {
      id: ids.assistantId,
      role: 'assistant',
      requestId: ids.requestId,
      status: 'connecting',
      text: '',
      completion: null,
      error: null,
    },
  ];
}

/** 根据当前请求的累计快照替换目标消息。身份不匹配或空闲快照不更新。 */
export function updateAssistantMessage(
  messages: readonly ChatMessage[],
  target: { messageId: MessageId; requestId: RequestId },
  state: RuntimeState,
): readonly ChatMessage[] {
  if (!isReplyState(state)) return messages;
  const index = messages.findIndex(({ id }) => id === target.messageId);
  const message = messages[index];
  if (message?.role !== 'assistant' || message.requestId !== target.requestId) return messages;

  const next = messages.slice();
  next[index] = { id: message.id, role: message.role, requestId: message.requestId, ...state };
  return next;
}

/** 历史必须由相邻的用户、助手消息对组成，且尚未追加当前轮次。大小限制由服务端校验。 */
export function buildConversationContext(
  history: readonly ChatMessage[],
  current: UserMessage,
): ConversationMessage[] {
  if (!current.text.trim()) throw new Error('The current user message must not be blank.');

  const messages: ConversationMessage[] = [];
  const seenIds = new Set<MessageId>([current.id]);
  for (let index = 0; index < history.length; index += 2) {
    const user = history[index];
    const assistant = history[index + 1];
    if (
      user?.role !== 'user' ||
      assistant?.role !== 'assistant' ||
      user.id === assistant.id ||
      seenIds.has(user.id) ||
      seenIds.has(assistant.id)
    ) {
      throw new Error('History must contain distinct user and assistant message pairs.');
    }
    seenIds.add(user.id);
    seenIds.add(assistant.id);

    if (assistant.status === 'completed' && user.text.trim() && assistant.text.trim()) {
      messages.push(
        { role: 'user', content: user.text },
        { role: 'assistant', content: assistant.text },
      );
    }
  }

  messages.push({ role: 'user', content: current.text });
  return messages;
}

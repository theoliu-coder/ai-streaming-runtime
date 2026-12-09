export type MessageRole = 'user' | 'assistant';

/** 发送给模型的消息，仅包含角色与正文。 */
export interface ConversationMessage {
  readonly role: MessageRole;
  readonly content: string;
}

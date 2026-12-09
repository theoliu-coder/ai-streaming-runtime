import type { RuntimeState, RuntimeStatus } from '../runtime/runtime-types.js';

export type SessionId = string;
export type MessageId = string;
export type RequestId = string;

/** 会话消息保留本地身份，助手消息复用运行时的进度与终态数据。 */
export type ChatMessage = { readonly id: MessageId } & (
  | { readonly role: 'user'; readonly text: string }
  | ({
      readonly role: 'assistant';
      readonly requestId: RequestId;
      readonly status: Exclude<RuntimeStatus, 'idle'>;
    } & RuntimeState)
);

export interface ChatSession {
  readonly id: SessionId;
  readonly messages: readonly ChatMessage[];
}

export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export type ChatStreamEvent =
  | {
      event: 'delta';
      data: {
        text: string;
      };
    }
  | {
      event: 'done';
      data: {
        finishReason: 'stop';
        model: string;
        usage: TokenUsage;
      };
    }
  | {
      event: 'error';
      data: {
        error: {
          code: string;
          message: string;
        };
      };
    };

/**
 * 将结构化聊天事件编码为 SSE 文本。
 * 每个事件以一个空行结束。
 */
export function encodeSSE(message: ChatStreamEvent): string {
  return `event: ${message.event}\ndata: ${JSON.stringify(message.data)}\n\n`;
}

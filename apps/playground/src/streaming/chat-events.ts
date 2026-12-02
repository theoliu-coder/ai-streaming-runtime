import type { SSEEvent } from './sse-parser.js';

interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

interface ChatErrorDetails {
  code: string;
  message: string;
}

export type ChatStreamEvent =
  | { event: 'delta'; data: { text: string } }
  | { event: 'done'; data: { finishReason: 'stop'; model: string; usage: TokenUsage } }
  | { event: 'error'; data: { error: ChatErrorDetails } };

export class ChatTransportError extends Error {
  constructor(
    public readonly kind: 'cancelled' | 'timeout' | 'network' | 'http' | 'protocol' | 'server',
    public readonly code: string,
    message: string,
    public readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ChatTransportError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTokenCount(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

export function readChatError(value: unknown): ChatErrorDetails | undefined {
  if (!isRecord(value) || !isRecord(value.error)) return;
  const { code, message } = value.error;
  if (isNonBlank(code) && isNonBlank(message)) return { code, message };
}

export function parseChatEvent(frame: SSEEvent): ChatStreamEvent {
  const { event } = frame;
  if (event !== 'delta' && event !== 'done' && event !== 'error') {
    throw new ChatTransportError('protocol', 'UNKNOWN_EVENT', `Unknown chat event: ${event}.`);
  }

  let data: unknown;
  try {
    data = JSON.parse(frame.data);
  } catch (cause) {
    throw new ChatTransportError(
      'protocol',
      'INVALID_EVENT_JSON',
      'The chat event contains invalid JSON.',
      undefined,
      { cause },
    );
  }

  if (
    event === 'delta' &&
    isRecord(data) &&
    typeof data.text === 'string' &&
    data.text.length > 0
  ) {
    return { event, data: { text: data.text } };
  }

  if (event === 'done' && isRecord(data)) {
    const { finishReason, model, usage } = data;
    if (finishReason === 'stop' && isNonBlank(model) && isRecord(usage)) {
      const { promptTokens, completionTokens, totalTokens } = usage;
      if (
        isTokenCount(promptTokens) &&
        isTokenCount(completionTokens) &&
        isTokenCount(totalTokens)
      ) {
        return {
          event,
          data: { finishReason, model, usage: { promptTokens, completionTokens, totalTokens } },
        };
      }
    }
  }

  if (event === 'error') {
    const error = readChatError(data);
    if (error) return { event, data: { error } };
  }

  throw new ChatTransportError(
    'protocol',
    'INVALID_EVENT_PAYLOAD',
    `Invalid payload for chat event: ${event}.`,
  );
}

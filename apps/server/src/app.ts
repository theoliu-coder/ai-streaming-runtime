import { once } from 'node:events';
import express, { type ErrorRequestHandler, type Express, type Response } from 'express';
import z from 'zod';
import OpenAI from 'openai';
import { createDeepSeekClient, DEEPSEEK_MODEL, type DeepSeekClientOptions } from './deepseek.js';

import { encodeSSE, type TokenUsage } from './sse.js';

const STREAM_TIMEOUT_MS = 120_000;

const chatRequestSchema = z.strictObject({
  messages: z
    .array(
      z.discriminatedUnion('role', [
        z.strictObject({ role: z.literal('user'), content: z.string().trim().min(1).max(4000) }),
        z.strictObject({
          role: z.literal('assistant'),
          content: z
            .string()
            .max(4000)
            .refine((text) => text.trim().length > 0),
        }),
      ]),
    )
    .min(1)
    .max(21)
    .refine(
      (messages) =>
        messages.length % 2 === 1 &&
        messages.every(({ role }, index) => role === (index % 2 === 0 ? 'user' : 'assistant')),
    )
    .refine(
      (messages) => messages.reduce((length, { content }) => length + content.length, 0) <= 12000,
    ),
});

/** 将缺失或无效的 Token 计数归一为 null，避免误报为零。 */
function normalizeTokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function sendJsonError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

export interface AppOptions {
  deepSeek?: DeepSeekClientOptions;
  streamTimeoutMs?: number;
}

export function createApp({
  deepSeek,
  streamTimeoutMs = STREAM_TIMEOUT_MS,
}: AppOptions = {}): Express {
  const app = express();

  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'ai-runtime-server',
    });
  });

  app.post('/api/chat/stream', async (req, res) => {
    const result = chatRequestSchema.safeParse(req.body);

    if (!result.success) {
      sendJsonError(
        res,
        400,
        'INVALID_REQUEST',
        'Messages must alternate between user and assistant, start and end with user, and meet the input limits.',
      );

      return;
    }

    const controller = new AbortController();
    let timedOut = false;
    let clientDisconnected = false;
    let readingUpstreamStream = false;

    const canRespond = () => !clientDisconnected && !res.destroyed && !res.writableEnded;
    const onClose = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        controller.abort();
      }
    };

    // 在请求上游前注册监听，覆盖等待响应头期间的客户端断开。
    res.once('close', onClose);
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, streamTimeoutMs);

    // 响应头发送后，使用 SSE 事件报告错误。
    function sendError(status: number, code: string, message: string): void {
      if (!canRespond()) return;
      const error = { code, message };
      if (res.headersSent) {
        res.end(encodeSSE({ event: 'error', data: { error } }));
      } else {
        sendJsonError(res, status, code, message);
      }
    }

    try {
      if (!canRespond()) return;

      const stream = await createDeepSeekClient(deepSeek).chat.completions.create(
        {
          model: DEEPSEEK_MODEL,
          messages: result.data.messages,
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal: controller.signal },
      );

      if (controller.signal.aborted || !canRespond()) {
        stream.controller.abort();
        if (timedOut) sendError(504, 'UPSTREAM_TIMEOUT', 'The model request timed out.');
        return;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      let finishReason: string | null = null;
      let hasText = false;
      let model = DEEPSEEK_MODEL;
      let usage: TokenUsage = { promptTokens: null, completionTokens: null, totalTokens: null };

      readingUpstreamStream = true;
      for await (const chunk of stream) {
        if (controller.signal.aborted || !canRespond()) break;

        if (!chunk || !Array.isArray(chunk.choices)) {
          sendError(
            502,
            'INVALID_MODEL_RESPONSE',
            'The model service returned an invalid response.',
          );
          return;
        }

        if (typeof chunk.model === 'string' && chunk.model.trim().length > 0) model = chunk.model;
        if (chunk.usage) {
          usage = {
            promptTokens: normalizeTokenCount(chunk.usage.prompt_tokens),
            completionTokens: normalizeTokenCount(chunk.usage.completion_tokens),
            totalTokens: normalizeTokenCount(chunk.usage.total_tokens),
          };
        }

        const choice = chunk.choices[0];
        const delta = choice?.delta;
        const reason = choice?.finish_reason;
        const text = delta?.content;
        const invalidDelta =
          chunk.choices.length > 0 && (!delta || typeof delta !== 'object' || Array.isArray(delta));
        const invalidReason = reason !== null && reason !== undefined && typeof reason !== 'string';
        const invalidText = text !== null && text !== undefined && typeof text !== 'string';
        if (invalidDelta || invalidReason || invalidText) {
          sendError(
            502,
            'INVALID_MODEL_RESPONSE',
            'The model service returned an invalid response.',
          );
          return;
        }

        if (typeof reason === 'string') finishReason = reason;
        if (typeof text !== 'string' || text.length === 0) continue;

        // 仅用 trim 判断是否存在有效正文，写入时保留增量原文。
        if (text.trim().length > 0) hasText = true;
        // 等待下游缓冲区排空，断开或超时时中止等待。
        if (!res.write(encodeSSE({ event: 'delta', data: { text } }))) {
          await once(res, 'drain', { signal: controller.signal });
        }
      }

      readingUpstreamStream = false;

      // 等待迭代结束后再判断结果，以便收集尾部用量。
      if (!canRespond()) return;
      if (timedOut) {
        sendError(504, 'UPSTREAM_TIMEOUT', 'The model request timed out.');
        return;
      }
      if (stream.controller.signal.aborted || finishReason === null) {
        sendError(502, 'UPSTREAM_STREAM_INTERRUPTED', 'The upstream stream ended unexpectedly.');
        return;
      }
      if (finishReason === 'length') {
        sendError(502, 'MODEL_RESPONSE_TRUNCATED', 'The model response was truncated.');
        return;
      }
      if (finishReason !== 'stop') {
        sendError(
          502,
          'MODEL_RESPONSE_INCOMPLETE',
          'The model response did not complete normally.',
        );
        return;
      }
      if (!hasText) {
        sendError(502, 'EMPTY_MODEL_RESPONSE', 'The model did not return a valid text response.');
        return;
      }

      res.end(encodeSSE({ event: 'done', data: { finishReason: 'stop', model, usage } }));
    } catch (error: unknown) {
      if (!canRespond()) return;

      if (timedOut || error instanceof OpenAI.APIConnectionTimeoutError) {
        sendError(504, 'UPSTREAM_TIMEOUT', 'The model request timed out.');
      } else if (error instanceof OpenAI.APIConnectionError) {
        sendError(502, 'UPSTREAM_CONNECTION_ERROR', 'The model service could not be reached.');
      } else if (error instanceof SyntaxError && res.headersSent) {
        sendError(502, 'INVALID_MODEL_RESPONSE', 'The model service returned an invalid response.');
      } else if (error instanceof OpenAI.APIError) {
        if (error.status === 429) {
          sendError(429, 'UPSTREAM_RATE_LIMITED', 'The model service is rate limited.');
        } else {
          sendError(502, 'UPSTREAM_ERROR', 'The upstream model request failed.');
        }
      } else if (
        readingUpstreamStream &&
        error instanceof TypeError &&
        error.message === 'terminated' &&
        error.cause instanceof Error &&
        'code' in error.cause &&
        error.cause.code === 'UND_ERR_SOCKET'
      ) {
        // SDK 读取响应体时会透传 Node fetch 的 socket 中断错误。
        sendError(502, 'UPSTREAM_STREAM_INTERRUPTED', 'The upstream stream ended unexpectedly.');
      } else {
        sendError(500, 'INTERNAL_ERROR', 'An internal server error occurred.');
      }
    } finally {
      clearTimeout(timeoutId);
      res.off('close', onClose);
      controller.abort();
    }
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    // 响应头已发送时交给后续错误处理器，避免再次写入响应。
    if (res.headersSent) {
      next(error);
      return;
    }

    // JSON 解析错误发生在路由之前，按解析器错误类型转换为统一响应。
    const type =
      typeof error === 'object' && error !== null && 'type' in error ? error.type : undefined;

    if (type === 'entity.parse.failed') {
      sendJsonError(res, 400, 'INVALID_JSON', 'The request body must contain valid JSON.');
      return;
    }

    if (type === 'entity.too.large') {
      sendJsonError(res, 413, 'PAYLOAD_TOO_LARGE', 'The request body exceeds the 16 KB limit.');
      return;
    }

    if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
      sendJsonError(
        res,
        415,
        'UNSUPPORTED_ENCODING',
        'The request body uses an unsupported encoding or charset.',
      );
      return;
    }

    console.error('Unhandled request error:', {
      type: error instanceof Error ? error.name : 'UnknownError',
    });

    sendJsonError(res, 500, 'INTERNAL_ERROR', 'An internal error occurred.');
  };

  // 错误中间件必须在 JSON 解析器和所有路由之后注册。
  app.use(errorHandler);

  return app;
}

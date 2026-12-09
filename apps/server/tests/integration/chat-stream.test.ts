import { once } from 'node:events';
import type { RequestListener, ServerResponse } from 'node:http';
import { expect, test } from 'vitest';

import { createApp } from '../../src/app.js';
import { startMockUpstream } from '../helpers/mock-upstream.js';

const requestTimeoutMs = 4_000;
const fixtureModel = 'mock-model';

async function withServer(
  handler: RequestListener,
  run: (url: string) => Promise<void>,
  streamTimeoutMs = 10_000,
): Promise<void> {
  const upstream = await startMockUpstream(handler);
  try {
    const server = await startMockUpstream(
      createApp({
        deepSeek: { apiKey: 'test-key', baseURL: upstream.baseURL, timeoutMs: 8_000 },
        streamTimeoutMs,
      }),
    );
    try {
      await run(`${server.baseURL}/api/chat/stream`);
    } finally {
      await server.close();
    }
  } finally {
    await upstream.close();
  }
}

function post(
  url: string,
  body: unknown = { messages: [{ role: 'user', content: 'Hello' }] },
  signal = AbortSignal.timeout(requestTimeoutMs),
) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

function startStream(response: ServerResponse): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
}

function chunk(
  response: ServerResponse,
  content: string | null,
  finishReason: string | null = null,
  model = fixtureModel,
) {
  const data = {
    model,
    choices: [{ delta: { content }, finish_reason: finishReason }],
  };
  response.write(`data: ${JSON.stringify(data)}\n\n`);
}

function readEvents(body: string) {
  expect(body.endsWith('\n\n')).toBe(true);
  return body
    .slice(0, -2)
    .split('\n\n')
    .map((frame) => {
      const match = /^event: (delta|done|error)\ndata: (.+)$/.exec(frame);
      if (!match) throw new Error(`Invalid SSE frame: ${frame}`);
      return { event: match[1], data: JSON.parse(match[2]!) as unknown };
    });
}

function expectSSE(response: Response): void {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/^text\/event-stream\b/);
}

async function expectJSONError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toMatch(/^application\/json\b/);
  expect(await response.json()).toMatchObject({ error: { code, message: expect.any(String) } });
}

function streamError(code: string) {
  return { event: 'error', data: { error: { code, message: expect.any(String) } } };
}

async function readFirstDelta(reader: ReadableStreamDefaultReader<Uint8Array>) {
  // 一次读取可能只包含半帧，等到帧分隔符出现后再断言。
  const decoder = new TextDecoder();
  let body = '';
  while (!body.includes('\n\n')) {
    const next = await reader.read();
    if (next.done) throw new Error('Response ended before the first SSE frame.');
    body += decoder.decode(next.value, { stream: true });
  }
  expect(readEvents(body)).toEqual([{ event: 'delta', data: { text: 'partial' } }]);
}

test('preserves ordered text and emits one done event with separate usage', async () => {
  const text = ['Hello', ' ', '世界\n'];
  let upstreamRequest:
    { method?: string; path?: string; authorization?: string; body: unknown } | undefined;

  await withServer(
    (request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (data: string) => {
        body += data;
      });
      request.on('end', () => {
        upstreamRequest = {
          method: request.method,
          path: request.url,
          authorization: request.headers.authorization,
          body: JSON.parse(body) as unknown,
        };
        startStream(response);
        for (const part of text) chunk(response, part);
        chunk(response, null, 'stop');
        // 用量在结束原因之后单独到达，用于检测路由是否过早发送 done。
        response.write(
          'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}\n\n',
        );
        response.end('data: [DONE]\n\n');
      });
    },
    async (url) => {
      const response = await post(url);
      expectSSE(response);
      expect(readEvents(await response.text())).toEqual([
        ...text.map((part) => ({ event: 'delta', data: { text: part } })),
        {
          event: 'done',
          data: {
            finishReason: 'stop',
            model: fixtureModel,
            usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
          },
        },
      ]);
      expect(upstreamRequest).toEqual({
        method: 'POST',
        path: '/chat/completions',
        authorization: 'Bearer test-key',
        body: {
          model: expect.any(String),
          messages: [{ role: 'user', content: 'Hello' }],
          stream: true,
          stream_options: { include_usage: true },
        },
      });
    },
  );
});

test('keeps the last valid model name when the final upstream chunk has a blank name', async () => {
  const model = ' mock-model ';
  await withServer(
    (_request, response) => {
      startStream(response);
      chunk(response, 'Hello', null, model);
      chunk(response, null, 'stop', ' \t ');
      response.end('data: [DONE]\n\n');
    },
    async (url) => {
      const response = await post(url);
      expectSSE(response);
      expect(readEvents(await response.text())).toEqual([
        { event: 'delta', data: { text: 'Hello' } },
        {
          event: 'done',
          data: {
            finishReason: 'stop',
            model,
            usage: { promptTokens: null, completionTokens: null, totalTokens: null },
          },
        },
      ]);
    },
  );
});

test('forwards multi-turn messages in order and preserves original assistant text', async () => {
  const messages = [
    { role: 'user', content: '  First question  ' },
    { role: 'assistant', content: '  First reply\nWith a second line.\n ' },
    { role: 'user', content: 'Follow-up' },
  ];
  let received: unknown;
  await withServer(
    (request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (data: string) => {
        body += data;
      });
      request.on('end', () => {
        received = JSON.parse(body) as unknown;
        startStream(response);
        chunk(response, 'Next reply', 'stop');
        response.end('data: [DONE]\n\n');
      });
    },
    async (url) => {
      const response = await post(url, { messages });
      expectSSE(response);
      expect(readEvents(await response.text()).map(({ event }) => event)).toEqual([
        'delta',
        'done',
      ]);
      expect(received).toMatchObject({
        messages: [
          { role: 'user', content: 'First question' },
          { role: 'assistant', content: '  First reply\nWith a second line.\n ' },
          { role: 'user', content: 'Follow-up' },
        ],
      });
    },
  );
});

test('rejects invalid messages and oversized bodies without calling upstream', async () => {
  let calls = 0;
  await withServer(
    (_request, response) => {
      calls++;
      response.end();
    },
    async (url) => {
      const user = { role: 'user', content: 'Hello' };
      const assistant = { role: 'assistant', content: 'Reply' };
      const invalidMessages = [
        'Hello',
        [],
        [null],
        [{ ...user, role: 'system' }],
        [{ ...user, content: 1 }],
        [{ ...user, id: 'extra-field' }],
        [{ ...user, content: '   ' }],
        [user, { ...assistant, content: '\n\t ' }, user],
        [assistant, user, assistant],
        [user, user, user],
        [user, assistant],
        [user, ...Array.from({ length: 11 }, () => [assistant, user]).flat()],
        [{ ...user, content: 'x'.repeat(4001) }],
        [user, { ...assistant, content: 'x'.repeat(4001) }, user],
        Array.from({ length: 5 }, (_, index) => ({
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: 'x'.repeat(2401),
        })),
      ];
      for (const messages of invalidMessages) {
        await expectJSONError(await post(url, { messages }), 400, 'INVALID_REQUEST');
      }
      await expectJSONError(await post(url, { prompt: 'Hello' }), 400, 'INVALID_REQUEST');
      await expectJSONError(
        await post(url, { messages: [user], prompt: 'Hello' }),
        400,
        'INVALID_REQUEST',
      );
      const messages = [
        { ...user, content: '界'.repeat(4000) },
        { ...assistant, content: '界'.repeat(2000) },
        user,
      ];
      await expectJSONError(await post(url, { messages }), 413, 'PAYLOAD_TOO_LARGE');
      expect(calls).toBe(0);
    },
  );
});

test('returns an HTTP JSON error for upstream rate limiting', async () => {
  await withServer(
    (_request, response) => {
      response.writeHead(429, { 'Content-Type': 'application/json' });
      response.end('{"error":{"message":"Rate limit exceeded."}}');
    },
    async (url) => {
      await expectJSONError(await post(url), 429, 'UPSTREAM_RATE_LIMITED');
    },
  );
});

test('ends with one SSE error when upstream disconnects after a delta', async () => {
  let upstreamResponse: ServerResponse | undefined;
  await withServer(
    (_request, response) => {
      upstreamResponse = response;
      startStream(response);
      chunk(response, 'partial');
    },
    async (url) => {
      const response = await post(url);
      expectSSE(response);
      const reader = response.body!.getReader();
      try {
        await readFirstDelta(reader);
        // 确认下游已收到正文，再模拟上游硬断开。
        upstreamResponse!.destroy();

        const decoder = new TextDecoder();
        let tail = '';
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          tail += decoder.decode(next.value, { stream: true });
        }
        expect(readEvents(tail + decoder.decode())).toEqual([
          streamError('UPSTREAM_STREAM_INTERRUPTED'),
        ]);
      } finally {
        reader.releaseLock();
      }
    },
  );
});

test.each([
  {
    name: 'reports truncated output',
    text: 'partial',
    reason: 'length',
    code: 'MODEL_RESPONSE_TRUNCATED',
  },
  {
    name: 'reports an empty model response',
    text: null,
    reason: 'stop',
    code: 'EMPTY_MODEL_RESPONSE',
  },
])('$name', async ({ text, reason, code }) => {
  await withServer(
    (_request, response) => {
      startStream(response);
      chunk(response, text, reason);
      response.end('data: [DONE]\n\n');
    },
    async (url) => {
      const response = await post(url);
      expectSSE(response);
      expect(readEvents(await response.text())).toEqual([
        ...(text === null ? [] : [{ event: 'delta', data: { text } }]),
        streamError(code),
      ]);
    },
  );
});

test('returns HTTP 504 JSON when upstream stalls before headers', async () => {
  let called = false;
  await withServer(
    () => {
      called = true;
    },
    async (url) => {
      await expectJSONError(await post(url), 504, 'UPSTREAM_TIMEOUT');
      expect(called).toBe(true);
    },
    750,
  );
});

test('ends an open stream with one SSE timeout error', async () => {
  await withServer(
    (_request, response) => {
      startStream(response);
      chunk(response, 'partial');
    },
    async (url) => {
      const response = await post(url);
      expectSSE(response);
      expect(readEvents(await response.text())).toEqual([
        { event: 'delta', data: { text: 'partial' } },
        streamError('UPSTREAM_TIMEOUT'),
      ]);
    },
    750,
  );
});

test('closes the unfinished upstream connection when the client aborts', async () => {
  const controller = new AbortController();
  let upstreamResponse: ServerResponse | undefined;

  await withServer(
    (_request, response) => {
      upstreamResponse = response;
      startStream(response);
      chunk(response, 'partial');
    },
    async (url) => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(requestTimeoutMs)]);
      try {
        const response = await post(url, undefined, signal);
        expectSSE(response);
        const reader = response.body!.getReader();
        try {
          await readFirstDelta(reader);
          const socket = upstreamResponse!.socket!;
          // 先注册关闭监听，再取消请求，并在测试清理前确认上游断开。
          const closed = once(socket, 'close', { signal: AbortSignal.timeout(2_000) });
          controller.abort();

          await closed;
          expect(socket.destroyed).toBe(true);
          expect(upstreamResponse!.writableEnded).toBe(false);
        } finally {
          reader.releaseLock();
        }
      } finally {
        controller.abort();
      }
    },
  );
});

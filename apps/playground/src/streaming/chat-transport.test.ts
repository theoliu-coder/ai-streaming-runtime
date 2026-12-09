import { afterEach, expect, test, vi } from 'vitest';

import { streamChatEvents } from './chat-transport.js';

const messages = [{ role: 'user', content: 'Hello' }] as const;
const delta = 'event: delta\ndata: {"text":" 你好🙂\\n "}\n\n';
const doneData = {
  finishReason: 'stop',
  model: 'mock-model',
  usage: { promptTokens: 0, completionTokens: null, totalTokens: null },
};
const done = `event: done\ndata: ${JSON.stringify(doneData)}\n\n`;

function mockStream(
  chunks: string[],
  open = false,
  contentType = 'text/event-stream; charset=utf-8',
) {
  const cancel = vi.fn();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!open) controller.close();
    },
    cancel,
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(body, { headers: { 'Content-Type': contentType } }));
  vi.stubGlobal('fetch', fetchMock);
  return { body, cancel, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('yields ordered deltas and closes before yielding the first done event', async () => {
  // 尾部包含重复终止帧和额外增量，且响应不主动结束。
  const { body, cancel, fetchMock } = mockStream(
    [delta.slice(0, 17), delta.slice(17) + done + done + delta],
    true,
  );
  const events = streamChatEvents(messages);
  expect(await events.next()).toEqual({
    done: false,
    value: { event: 'delta', data: { text: ' 你好🙂\n ' } },
  });
  expect(await events.next()).toEqual({ done: false, value: { event: 'done', data: doneData } });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  expect(await events.next()).toEqual({ done: true, value: undefined });
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/chat/stream',
    expect.objectContaining({
      method: 'POST',
      body: '{"messages":[{"role":"user","content":"Hello"}]}',
    }),
  );
});

test('preserves the status and server code from an HTTP JSON error', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { error: { code: 'UPSTREAM_RATE_LIMITED', message: 'Rate limited.' } },
          { status: 429 },
        ),
      ),
  );
  await expect(streamChatEvents(messages).next()).rejects.toMatchObject({
    kind: 'http',
    status: 429,
    code: 'UPSTREAM_RATE_LIMITED',
    message: 'Rate limited.',
  });
});

test('rejects a non-SSE content type and cancels its body', async () => {
  const { body, cancel } = mockStream([], true, 'text/event-stream-invalid');
  await expect(streamChatEvents(messages).next()).rejects.toMatchObject({
    kind: 'protocol',
    code: 'INVALID_CONTENT_TYPE',
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test.each([
  { frame: 'event: extra\ndata: {}\n\n', code: 'UNKNOWN_EVENT' },
  { frame: 'event: delta\ndata: {\n\n', code: 'INVALID_EVENT_JSON' },
  { frame: 'event: delta\ndata: {"text":9}\n\n', code: 'INVALID_EVENT_PAYLOAD' },
  {
    frame: `event: done\ndata: ${JSON.stringify({ ...doneData, finishReason: 'length' })}\n\n`,
    code: 'INVALID_EVENT_PAYLOAD',
  },
  {
    frame:
      'event: done\ndata: {"finishReason":"stop","model":"mock","usage":{"promptTokens":-1,"completionTokens":null,"totalTokens":null}}\n\n',
    code: 'INVALID_EVENT_PAYLOAD',
  },
  {
    frame: 'event: error\ndata: {"error":{"code":"BAD","message":false}}\n\n',
    code: 'INVALID_EVENT_PAYLOAD',
  },
])('rejects invalid event input with $code', async ({ frame, code }) => {
  const { body, cancel } = mockStream([frame], true);
  await expect(streamChatEvents(messages).next()).rejects.toMatchObject({ kind: 'protocol', code });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test('throws the SSE business error and never yields trailing events', async () => {
  const frame =
    'event: error\ndata: {"error":{"code":"UPSTREAM_TIMEOUT","message":"Model timed out."}}\n\n';
  const { body, cancel } = mockStream([delta + frame + done], true);
  const events = streamChatEvents(messages);
  expect((await events.next()).value).toMatchObject({ event: 'delta' });
  await expect(events.next()).rejects.toMatchObject({ kind: 'server', code: 'UPSTREAM_TIMEOUT' });
  expect(await events.next()).toEqual({ done: true, value: undefined });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test('reports EOF without a done event as an interrupted stream', async () => {
  const { body } = mockStream([delta]);
  const events = streamChatEvents(messages);
  expect((await events.next()).value).toMatchObject({ event: 'delta' });
  await expect(events.next()).rejects.toMatchObject({
    kind: 'protocol',
    code: 'STREAM_INTERRUPTED',
  });
  expect(body.locked).toBe(false);
});

test('cancels a paused generator without waiting for the next pull', async () => {
  const controller = new AbortController();
  const { body, cancel } = mockStream([delta + done], true);
  const events = streamChatEvents(messages, { signal: controller.signal });
  expect((await events.next()).value).toMatchObject({ event: 'delta' });
  controller.abort();
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  await expect(events.next()).rejects.toMatchObject({
    kind: 'cancelled',
    code: 'REQUEST_CANCELLED',
  });
});

test('times out while waiting for response headers', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    ),
  );
  const result = streamChatEvents(messages, { timeoutMs: 50 }).next();
  const assertion = expect(result).rejects.toMatchObject({
    kind: 'timeout',
    code: 'REQUEST_TIMEOUT',
  });
  await vi.advanceTimersByTimeAsync(50);
  await assertion;
  expect(vi.getTimerCount()).toBe(0);
});

test('times out while waiting for another body chunk', async () => {
  vi.useFakeTimers();
  const { body, cancel } = mockStream([delta], true);
  const events = streamChatEvents(messages, { timeoutMs: 50 });
  await events.next();
  const assertion = expect(events.next()).rejects.toMatchObject({
    kind: 'timeout',
    code: 'REQUEST_TIMEOUT',
  });
  await vi.advanceTimersByTimeAsync(50);
  await assertion;
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test('cleans up the reader, timeout and external listener on early break', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
  const { body, cancel } = mockStream([delta], true);
  for await (const event of streamChatEvents(messages, { signal: controller.signal })) {
    expect(event.event).toBe('delta');
    break;
  }
  expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test('classifies a body read failure as a network error and releases the lock', async () => {
  const cause = new TypeError('Connection lost.');
  const body = new ReadableStream({
    start(controller) {
      controller.error(cause);
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(body, {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    ),
  );
  await expect(streamChatEvents(messages).next()).rejects.toMatchObject({
    kind: 'network',
    code: 'NETWORK_ERROR',
    cause,
  });
  expect(body.locked).toBe(false);
});

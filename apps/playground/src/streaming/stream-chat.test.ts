import { afterEach, expect, test, vi } from 'vitest';

import { streamChat } from './stream-chat.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('releases the reader without cancellation before yielding the EOF flush', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // 截断的 UTF-8 序列只在 EOF 刷新时产生替换字符。
      controller.enqueue(Uint8Array.of(0xe4));
      controller.close();
    },
  });
  const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })),
  );

  const chunks = streamChat([{ role: 'user', content: 'Hello' }]);
  expect(await chunks.next()).toEqual({ done: false, value: '\uFFFD' });
  expect(body.locked).toBe(false);
  expect(await chunks.next()).toEqual({ done: true, value: undefined });
  expect(cancel).not.toHaveBeenCalled();
});

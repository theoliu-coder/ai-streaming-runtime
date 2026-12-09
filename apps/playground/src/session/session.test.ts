import { expect, test, vi } from 'vitest';

import type { ConversationMessage } from '../conversation.js';
import type { RuntimeTransport } from '../runtime/runtime-types.js';
import { ChatTransportError } from '../streaming/chat-transport.js';
import * as messages from './messages.js';
import { createSession } from './session.js';

const delta = { event: 'delta', data: { text: '  Partial\n' } } as const;
const done = {
  event: 'done',
  data: {
    finishReason: 'stop',
    model: 'mock-model',
    usage: { promptTokens: 0, completionTokens: null, totalTokens: null },
  },
} as const;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

test('publishes one first-turn placeholder, streams snapshots and sends completed history on the second turn', async () => {
  const inputs: (readonly ConversationMessage[])[] = [];
  const session = createSession('chat', async function* (context) {
    inputs.push(context);
    yield delta;
    yield done;
  });
  const subscriber = vi.fn();
  const unsubscribe = session.subscribe(subscriber);
  const initial = session.getState();
  expect(initial).toEqual({ id: 'chat', messages: [] });
  expect(subscriber).not.toHaveBeenCalled();

  await session.send('  First  ');
  const first = session.getState();
  expect(first.messages).toEqual([
    { id: 'chat:1:user', role: 'user', text: 'First' },
    {
      id: 'chat:1:assistant',
      requestId: 'chat:1',
      role: 'assistant',
      status: 'completed',
      text: delta.data.text,
      completion: done.data,
      error: null,
    },
  ]);
  expect(subscriber.mock.calls.map(([snapshot]) => snapshot.messages[1].status)).toEqual([
    'connecting',
    'streaming',
    'completed',
  ]);
  expect(subscriber.mock.calls[0]?.[0].messages[1]).toMatchObject({
    status: 'connecting',
    text: '',
  });

  unsubscribe();
  await session.send('Second');
  expect(subscriber).toHaveBeenCalledTimes(3);
  expect(inputs).toEqual([
    [{ role: 'user', content: 'First' }],
    [
      { role: 'user', content: 'First' },
      { role: 'assistant', content: delta.data.text },
      { role: 'user', content: 'Second' },
    ],
  ]);
  expect(initial.messages).toEqual([]);
  expect(first.messages).toHaveLength(2);
  expect(session.getState().messages[1]).toBe(first.messages[1]);
  expect(first.messages[1]).toHaveProperty('completion', done.data);
});

test('keeps partial failed replies and excludes failed and blank completed turns', async () => {
  const error = new ChatTransportError('network', 'NETWORK_ERROR', 'The connection was lost.');
  const transport = vi.fn<RuntimeTransport>(async function* (context) {
    const current = context.at(-1)?.content;
    if (current === 'Interrupted') {
      yield delta;
      throw error;
    }
    yield done;
  });
  const session = createSession('chat', transport);

  await session.send('Interrupted');
  const failed = session.getState().messages[1];
  expect(failed).toMatchObject({ status: 'failed', text: delta.data.text });
  if (failed?.role !== 'assistant') throw new Error('Expected an assistant message.');
  expect(failed.error).toBe(error);
  await session.send('Blank answer');
  await session.send('Follow-up');

  expect(transport.mock.calls[2]?.[0]).toEqual([{ role: 'user', content: 'Follow-up' }]);
  expect(session.getState().messages).toHaveLength(6);
  expect(session.getState().messages[3]).toMatchObject({ status: 'completed', text: '' });
});

test.each([
  { status: 400, code: 'INVALID_REQUEST' },
  { status: 413, code: 'PAYLOAD_TOO_LARGE' },
])('projects HTTP $status input errors and forwards the full history', async ({ status, code }) => {
  const error = new ChatTransportError('http', code, 'The input exceeds a server limit.', status);
  const text = 'x'.repeat(4001);
  const transport = vi.fn<RuntimeTransport>(async function* (context) {
    if (context.length > 1) throw error;
    yield { event: 'delta', data: { text } };
    yield done;
  });
  const session = createSession('chat', transport);

  await session.send('First');
  const prior = session.getState();
  await session.send('Second');

  expect(transport.mock.calls[1]?.[0]).toEqual([
    { role: 'user', content: 'First' },
    { role: 'assistant', content: text },
    { role: 'user', content: 'Second' },
  ]);
  const state = session.getState();
  expect(state.messages[1]).toBe(prior.messages[1]);
  const reply = state.messages[3];
  expect(reply).toMatchObject({ status: 'failed', text: '' });
  if (reply?.role !== 'assistant') throw new Error('Expected an assistant message.');
  expect(reply.error).toBe(error);
});

test('rejects invalid input or a context error before committing the pair', async () => {
  const transport = vi.fn<RuntimeTransport>(async function* () {
    yield done;
  });
  const session = createSession('chat', transport);
  const initial = session.getState();
  const subscriber = vi.fn();
  session.subscribe(subscriber);
  await expect(session.send(' \t ')).rejects.toBeInstanceOf(RangeError);
  await expect(session.send('x'.repeat(4001))).rejects.toBeInstanceOf(RangeError);
  const failure = new Error('Invalid history.');
  const build = vi.spyOn(messages, 'buildConversationContext').mockImplementationOnce(() => {
    throw failure;
  });

  try {
    await expect(session.send('Valid prompt')).rejects.toBe(failure);
    expect(session.getState()).toBe(initial);
    expect(subscriber).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  } finally {
    build.mockRestore();
  }
  await session.send('Valid prompt');
  expect(session.getState().messages[1]).toMatchObject({
    status: 'completed',
    requestId: 'chat:1',
  });
});

test.each(['cancel', 'dispose'] as const)(
  'handles synchronous %s on the first snapshot without starting transport',
  async (action) => {
    const transport = vi.fn<RuntimeTransport>();
    const session = createSession('chat', transport);
    const laterSubscriber = vi.fn();
    session.subscribe((state) => {
      if (state.messages[1]?.role === 'assistant' && state.messages[1].status === 'connecting')
        session[action]();
    });
    session.subscribe(laterSubscriber);

    await session.send('First');

    expect(transport).not.toHaveBeenCalled();
    expect(session.getState().messages[1]).toMatchObject({ status: 'cancelled', text: '' });
    if (action === 'cancel')
      expect(laterSubscriber).toHaveBeenCalledExactlyOnceWith(session.getState());
    else expect(laterSubscriber).not.toHaveBeenCalled();
  },
);

test('cancels synchronously during streaming, suppresses the stale snapshot and closes the iterator', async () => {
  const closed = vi.fn();
  const session = createSession('chat', async function* (_context, { signal }) {
    try {
      yield delta;
      yield done;
    } finally {
      closed(signal.aborted);
    }
  });
  const laterSubscriber = vi.fn();
  session.subscribe(({ messages }) => {
    const reply = messages[1];
    if (reply?.role === 'assistant' && reply.status === 'streaming') session.cancel();
  });
  session.subscribe(laterSubscriber);

  await session.send('First');

  expect(closed).toHaveBeenCalledExactlyOnceWith(true);
  expect(session.getState().messages[1]).toMatchObject({
    status: 'cancelled',
    text: delta.data.text,
  });
  expect(laterSubscriber.mock.calls.map(([state]) => state.messages[1].status)).toEqual([
    'connecting',
    'cancelled',
  ]);
});

test('ignores duplicate sends and permits an immediate replacement while the old request settles', async () => {
  const oldWaiting = gate();
  const oldRelease = gate();
  const replacementRelease = gate();
  const transport = vi.fn<RuntimeTransport>(async function* (context) {
    if (context[0]?.content === 'First') {
      yield delta;
      oldWaiting.open();
      await oldRelease.wait;
      throw new Error('Late transport failure.');
    }
    await replacementRelease.wait;
    yield done;
  });
  const session = createSession('chat', transport);
  const first = session.send('First');
  await oldWaiting.wait;
  await session.send('Duplicate');
  expect(transport).toHaveBeenCalledTimes(1);
  session.cancel();
  const replacement = session.send('Second');
  const current = session.getState();
  expect(transport.mock.calls[0]?.[1].signal.aborted).toBe(true);
  expect(transport.mock.calls[1]?.[0]).toEqual([{ role: 'user', content: 'Second' }]);
  oldRelease.open();
  await first;

  expect(session.getState()).toBe(current);
  expect(current.messages[1]).toMatchObject({ status: 'cancelled', text: delta.data.text });
  replacementRelease.open();
  await replacement;
  expect(session.getState().messages[3]).toMatchObject({ status: 'completed' });
});

test('can send from a completion notification without exposing an obsolete snapshot', async () => {
  const session = createSession('chat', async function* () {
    yield delta;
    yield done;
  });
  let second: Promise<void> | undefined;
  const subscriber = vi.fn();
  session.subscribe(({ messages }) => {
    const reply = messages[1];
    if (messages.length === 2 && reply?.role === 'assistant' && reply.status === 'completed') {
      second = session.send('Second');
    }
  });
  session.subscribe(subscriber);

  await session.send('First');
  expect(second).toBeDefined();
  await second;

  expect(subscriber.mock.calls.map(([state]) => state.messages.length)).toEqual([2, 2, 4, 4, 4]);
  expect(session.getState().messages[3]).toMatchObject({
    status: 'completed',
    requestId: 'chat:2',
  });
});

test('disposes active work and subscriptions without affecting another session', async () => {
  const firstWaiting = gate();
  const secondWaiting = gate();
  const secondRelease = gate();
  const transport = vi.fn<RuntimeTransport>(async function* (context, { signal }) {
    yield delta;
    if (context[0]?.content === 'First') {
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        firstWaiting.open();
      });
    } else {
      secondWaiting.open();
      await secondRelease.wait;
    }
    yield done;
  });
  const session = createSession('first', transport);
  const other = createSession('other', transport);
  const subscriber = vi.fn();
  session.subscribe(subscriber);
  const first = session.send('First');
  const second = other.send('Second');
  await Promise.all([firstWaiting.wait, secondWaiting.wait]);

  session.dispose();
  session.dispose();
  const frozen = session.getState();
  session.subscribe(subscriber)();
  session.cancel();
  await session.send('Ignored');
  await first;

  expect(session.getState()).toBe(frozen);
  expect(frozen.messages[1]).toMatchObject({ status: 'cancelled', text: delta.data.text });
  expect(subscriber).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls.map(([, options]) => options.signal.aborted)).toEqual([true, false]);
  expect(other.getState().messages[1]).toMatchObject({ status: 'streaming' });
  secondRelease.open();
  await second;
  expect(other.getState().messages[1]).toMatchObject({ status: 'completed' });
});

test.each(['close', 'missing return', 'throw', 'reject'] as const)(
  'skips the first pull after synchronous factory cancellation with %s',
  async (mode) => {
    const next = vi.fn(async () => ({ done: true as const, value: undefined }));
    const close = vi.fn(() => {
      const error = new Error('Iterator close failed.');
      if (mode === 'throw') throw error;
      if (mode === 'reject') return Promise.reject(error);
      return Promise.resolve({ done: true as const, value: undefined });
    });
    let aborted = false;
    const session = createSession('chat', (_context, { signal }) => {
      session.cancel();
      aborted = signal.aborted;
      return {
        [Symbol.asyncIterator]: () =>
          mode === 'missing return' ? { next } : { next, return: close },
      };
    });

    await session.send('First');

    expect(next).not.toHaveBeenCalled();
    expect(aborted).toBe(true);
    expect(close).toHaveBeenCalledTimes(mode === 'missing return' ? 0 : 1);
    expect(session.getState().messages[1]).toMatchObject({ status: 'cancelled' });
  },
);

test.each(['cancel', 'dispose'] as const)(
  'isolates a delayed iterator close rejection after %s while completion is pending',
  async (action) => {
    const closing = gate();
    const releaseClose = gate();
    const releaseReplacement = gate();
    const transport = vi.fn<RuntimeTransport>(async function* (context) {
      if (context.at(-1)?.content === 'Replacement') {
        await releaseReplacement.wait;
        yield done;
        return;
      }

      try {
        yield delta;
        yield done;
      } finally {
        closing.open();
        await releaseClose.wait;
        throw new Error('Old iterator close failed.');
      }
    });
    const session = createSession('chat', transport);
    const laterSubscriber = vi.fn();
    let replacement: Promise<void> | undefined;
    if (action === 'cancel') {
      session.subscribe(({ messages }) => {
        const original = messages[1];
        if (
          messages.length === 2 &&
          original?.role === 'assistant' &&
          original.status === 'cancelled'
        ) {
          replacement = session.send('Replacement');
        }
      });
    }
    session.subscribe(laterSubscriber);

    const original = session.send('First');
    await closing.wait;
    expect(session.getState().messages[1]).toMatchObject({ status: 'streaming' });
    session[action]();
    const current = session.getState();
    const notificationCount = laterSubscriber.mock.calls.length;

    expect(current.messages[1]).toMatchObject({ status: 'cancelled', text: delta.data.text });
    expect(transport.mock.calls[0]?.[1].signal.aborted).toBe(true);
    if (action === 'cancel') {
      expect(current.messages[3]).toMatchObject({ status: 'connecting', requestId: 'chat:2' });
      expect(laterSubscriber.mock.lastCall?.[0]).toBe(current);
      expect(
        laterSubscriber.mock.calls.map(([snapshot]) => snapshot.messages.at(-1).status),
      ).toEqual(['connecting', 'streaming', 'connecting']);
    } else {
      expect(notificationCount).toBe(2);
    }

    releaseClose.open();
    await original;
    expect(session.getState()).toBe(current);
    expect(laterSubscriber).toHaveBeenCalledTimes(notificationCount);

    if (action === 'cancel') {
      releaseReplacement.open();
      await replacement;
      expect(session.getState().messages[1]).toBe(current.messages[1]);
      expect(session.getState().messages[3]).toMatchObject({
        status: 'completed',
        requestId: 'chat:2',
      });
    }
  },
);

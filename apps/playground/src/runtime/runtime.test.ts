import type { ConversationMessage } from '../conversation.js';
import { expect, test, vi } from 'vitest';

import { ChatTransportError, type streamChatEvents } from '../streaming/chat-transport.js';
import { createRuntime } from './runtime.js';
import type { CompletionData, RuntimeTransport } from './runtime-types.js';

const userMessages = (content: string): ConversationMessage[] => [{ role: 'user', content }];

const completion: CompletionData = {
  finishReason: 'stop',
  model: 'mock-model',
  usage: { promptTokens: 0, completionTokens: null, totalTokens: null },
};
const done = { event: 'done', data: completion } as const;
const delta = { event: 'delta', data: { text: ' hello ' } } as const;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

test('delivers completion after iterator cleanup and never reads trailing events', async () => {
  const closing = gate();
  const release = gate();
  const trailing = vi.fn();
  const transport: RuntimeTransport = async function* () {
    try {
      yield delta;
      yield { event: 'delta', data: { text: 'world' } };
      yield done;
      trailing();
    } finally {
      closing.open();
      await release.wait;
    }
  };
  const runtime = createRuntime(transport);
  const subscriber = vi.fn();
  runtime.subscribe(subscriber);
  expect(runtime.getState().status).toBe('idle');
  expect(subscriber).not.toHaveBeenCalled();

  const run = runtime.start(userMessages('Hello'));
  await closing.wait;
  expect(runtime.getState()).toMatchObject({ status: 'streaming', text: ' hello world' });
  release.open();
  await run;

  expect(runtime.getState().completion).toBe(completion);
  expect(trailing).not.toHaveBeenCalled();
  expect(subscriber.mock.calls.map(([state]) => state.status)).toEqual([
    'connecting',
    'streaming',
    'streaming',
    'completed',
  ]);
});

test('cancels a pending completion and preserves the replacement task after iterator cleanup', async () => {
  const closing = gate();
  const close = gate();
  const completeReplacement = gate();
  const runtime = createRuntime(async function* (messages) {
    if (messages[0]?.content === 'First') {
      try {
        yield delta;
        yield done;
      } finally {
        closing.open();
        await close.wait;
      }
      return;
    }
    await completeReplacement.wait;
    yield done;
  });
  const subscriber = vi.fn();
  runtime.subscribe(subscriber);

  const first = runtime.start(userMessages('First'));
  await closing.wait;
  runtime.cancel();
  expect(runtime.getState()).toMatchObject({ status: 'cancelled', text: ' hello ' });
  const replacement = runtime.start(userMessages('Second'));
  const current = runtime.getState();

  close.open();
  await first;
  expect(runtime.getState()).toBe(current);
  expect(current.status).toBe('connecting');
  expect(subscriber.mock.calls.map(([state]) => state.status)).toEqual([
    'connecting',
    'streaming',
    'cancelled',
    'connecting',
  ]);

  completeReplacement.open();
  await replacement;
  expect(runtime.getState()).toMatchObject({ status: 'completed', text: '', completion });
});

test('ignores a repeated start and cancels while waiting for the first event', async () => {
  const transport = vi.fn<RuntimeTransport>(async function* (_messages, { signal }) {
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    yield done;
  });
  const runtime = createRuntime(transport);
  const subscriber = vi.fn();
  runtime.subscribe(subscriber);

  const run = runtime.start(userMessages('First'));
  await runtime.start(userMessages('Ignored'));
  runtime.cancel();
  runtime.cancel();
  await run;

  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0]?.[1].signal.aborted).toBe(true);
  expect(runtime.getState()).toMatchObject({ status: 'cancelled', text: '' });
  expect(subscriber.mock.calls.map(([state]) => state.status)).toEqual(['connecting', 'cancelled']);
});

test.each(['event', 'error'])(
  'isolates a cancelled task that later returns an %s',
  async (late) => {
    const waiting = gate();
    const release = gate();
    const next = gate();
    const finalized = vi.fn();
    const runtime = createRuntime(async function* (messages) {
      if (messages[0]?.content === 'Old') {
        try {
          yield delta;
          waiting.open();
          await release.wait;
          if (late === 'error') throw new Error('Late failure.');
          yield delta;
        } finally {
          finalized();
        }
        return;
      }
      await next.wait;
      yield done;
    });

    const oldRun = runtime.start(userMessages('Old'));
    await waiting.wait;
    runtime.cancel();
    expect(runtime.getState()).toMatchObject({ status: 'cancelled', text: ' hello ' });
    const newRun = runtime.start(userMessages('New'));
    const current = runtime.getState();
    release.open();
    await oldRun;

    expect(finalized).toHaveBeenCalledOnce();
    expect(runtime.getState()).toBe(current);
    expect(current).toMatchObject({ status: 'connecting', text: '' });
    next.open();
    await newRun;
    expect(runtime.getState().status).toBe('completed');
  },
);

test.each([
  new ChatTransportError('timeout', 'REQUEST_TIMEOUT', 'Timed out.'),
  new ChatTransportError('network', 'NETWORK_ERROR', 'Connection lost.'),
  'Unexpected rejection',
])('keeps partial text and reports a transport failure for %s', async (cause) => {
  const runtime = createRuntime(async function* () {
    yield delta;
    throw cause;
  });

  await runtime.start(userMessages('Hello'));

  const state = runtime.getState();
  expect(state).toMatchObject({ status: 'failed', text: ' hello ' });
  if (cause instanceof Error) expect(state.error).toBe(cause);
  else expect(state.error).toMatchObject({ cause });
});

test('fails if the transport ends without completion', async () => {
  const runtime = createRuntime(async function* () {
    yield delta;
  });

  await runtime.start(userMessages('Hello'));

  expect(runtime.getState()).toMatchObject({
    status: 'failed',
    text: ' hello ',
    error: { message: 'The transport ended before a done event.' },
  });
});

test('cancels during connecting notification before opening the transport', async () => {
  const transport = vi.fn<typeof streamChatEvents>();
  const runtime = createRuntime(transport);
  const seen = vi.fn();
  runtime.subscribe((state) => {
    if (state.status === 'connecting') runtime.cancel();
  });
  runtime.subscribe(seen);

  await runtime.start(userMessages('Hello'));

  expect(transport).not.toHaveBeenCalled();
  expect(seen).toHaveBeenCalledExactlyOnceWith(runtime.getState());
  expect(runtime.getState().status).toBe('cancelled');
});

test('restarts from a terminal subscriber without delivering a stale snapshot', async () => {
  const next = gate();
  const runtime = createRuntime(async function* (messages) {
    if (messages[0]?.content === 'Second') await next.wait;
    yield done;
  });
  let second: Promise<void> | undefined;
  const seen = vi.fn();
  runtime.subscribe((state) => {
    if (state.status === 'completed' && !second) second = runtime.start(userMessages('Second'));
  });
  runtime.subscribe(seen);

  await runtime.start(userMessages('First'));
  expect(runtime.getState().status).toBe('connecting');
  expect(seen.mock.calls.map(([state]) => state.status)).toEqual(['connecting', 'connecting']);
  next.open();
  await second;
  expect(runtime.getState().status).toBe('completed');
});

test('disposes during streaming notification, aborts and closes only its own task', async () => {
  const closed = vi.fn();
  const trailing = vi.fn();
  const transport = vi.fn<RuntimeTransport>(async function* (_messages, { signal }) {
    try {
      yield delta;
      trailing();
      yield done;
    } finally {
      closed(signal.aborted);
    }
  });
  const runtime = createRuntime(transport);
  const other = createRuntime(transport);
  const seen = vi.fn();
  runtime.subscribe((state) => {
    if (state.status === 'streaming') runtime.dispose();
  });
  runtime.subscribe(seen);

  await runtime.start(userMessages('Disposed'));
  runtime.dispose();
  runtime.cancel();
  runtime.subscribe(seen)();
  await runtime.start(userMessages('Ignored'));

  expect(runtime.getState()).toMatchObject({ status: 'cancelled', text: ' hello ' });
  expect(seen).toHaveBeenCalledTimes(1);
  expect(closed).toHaveBeenCalledExactlyOnceWith(true);
  expect(trailing).not.toHaveBeenCalled();
  expect(transport).toHaveBeenCalledTimes(1);
  expect(other.getState().status).toBe('idle');
  await other.start(userMessages('Independent'));
  expect(other.getState().status).toBe('completed');
});

import { expect, test, vi } from 'vitest';

import type { RuntimeTransport } from '../runtime/runtime-types.js';
import { createSessionManager } from './session-manager.js';

const done = {
  event: 'done',
  data: {
    finishReason: 'stop',
    model: 'mock-model',
    usage: { promptTokens: null, completionTokens: null, totalTokens: null },
  },
} as const;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

test('registers independent sessions, returns collection snapshots and never reuses removed IDs', () => {
  const transport = vi.fn<RuntimeTransport>();
  const manager = createSessionManager(transport);
  const other = createSessionManager(transport);
  expect(manager.getSessions()).toEqual([]);
  const first = manager.createSession();
  const second = manager.createSession();
  const id = first.getState().id;
  const otherFirst = other.createSession();
  expect(otherFirst.getState().id).toBe(id);
  expect(otherFirst).not.toBe(first);
  expect(first.getState().messages).toEqual([]);
  const snapshot = manager.getSessions();
  expect(snapshot).toEqual([first, second]);
  (manager.getSessions() as unknown[]).length = 0;
  expect(manager.getSession(id)).toBe(first);
  expect(manager.removeSession('missing')).toBe(false);
  expect(manager.removeSession(id)).toBe(true);
  expect(manager.removeSession(id)).toBe(false);
  expect(manager.getSession(id)).toBeUndefined();
  expect(other.getSession(id)).toBe(otherFirst);
  const replacement = manager.createSession();
  expect(new Set([id, second.getState().id, replacement.getState().id]).size).toBe(3);
  expect(snapshot).toEqual([first, second]);
  expect(manager.getSessions()).toEqual([second, replacement]);
  expect(replacement.getState().messages).toEqual([]);
  manager.dispose();
  other.dispose();
});

test('runs sessions concurrently with independent cancellation, histories and contexts', async () => {
  const a = gate();
  const b = gate();
  const transport = vi.fn<RuntimeTransport>(async function* (context) {
    const text = context.at(-1)?.content ?? '';
    yield { event: 'delta', data: { text: `Reply to ${text}` } };
    if (text === 'A') await a.wait;
    if (text === 'B') await b.wait;
    yield done;
  });
  const manager = createSessionManager(transport);
  const first = manager.createSession();
  const second = manager.createSession();
  const aRun = first.send('A');
  const bRun = second.send('B');
  await first.send('Duplicate');

  expect(transport).toHaveBeenCalledTimes(2);
  first.cancel();
  expect(transport.mock.calls.map(([, { signal }]) => signal.aborted)).toEqual([true, false]);
  a.open();
  b.open();
  await Promise.all([aRun, bRun]);
  expect(first.getState().messages[1]).toMatchObject({ status: 'cancelled' });
  expect(second.getState().messages[1]).toMatchObject({ status: 'completed' });

  await Promise.all([first.send('A2'), second.send('B2')]);
  expect(transport.mock.calls.slice(2).map(([context]) => context)).toEqual([
    [{ role: 'user', content: 'A2' }],
    [
      { role: 'user', content: 'B' },
      { role: 'assistant', content: 'Reply to B' },
      { role: 'user', content: 'B2' },
    ],
  ]);
  expect(first.getState().messages[3]?.id).not.toBe(second.getState().messages[3]?.id);
  manager.dispose();
});

test('unregisters before abort callbacks and ignores late work from a removed session', async () => {
  const waiting = gate();
  const release = gate();
  const transport = vi.fn<RuntimeTransport>(async function* (context) {
    if (context[0]?.content === 'Remove me') {
      waiting.open();
      await release.wait;
    }
    yield done;
  });
  const manager = createSessionManager(transport);
  const removed = manager.createSession();
  const id = removed.getState().id;
  const run = removed.send('Remove me');
  await waiting.wait;
  let observed: unknown;
  let replacement: ReturnType<typeof manager.createSession> | undefined;
  transport.mock.calls[0]?.[1].signal.addEventListener('abort', () => {
    observed = [manager.getSession(id), manager.removeSession(id)];
    replacement = manager.createSession();
  });

  expect(manager.removeSession(id)).toBe(true);
  expect(observed).toEqual([undefined, false]);
  if (!replacement) throw new Error('Expected a replacement session.');
  await replacement.send('New');
  const snapshot = replacement.getState();
  release.open();
  await run;
  await removed.send('Ignored');

  expect(replacement.getState()).toBe(snapshot);
  expect(snapshot.id).not.toBe(id);
  expect(removed.getState().messages[1]).toMatchObject({ status: 'cancelled' });
  expect(transport).toHaveBeenCalledTimes(2);
  manager.dispose();
});

test('clears all registrations before abort callbacks and prevents reentrant creation on disposal', async () => {
  const waiting = gate();
  const transport = vi.fn<RuntimeTransport>(async function* (_context, { signal }) {
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    yield done;
  });
  const manager = createSessionManager(transport);
  const first = manager.createSession();
  const second = manager.createSession();
  const firstRun = first.send('First');
  const secondRun = second.send('Second');
  const callbacks = vi.fn();
  transport.mock.calls[0]?.[1].signal.addEventListener('abort', () => {
    manager.dispose();
    callbacks(manager.getSessions(), manager.removeSession(second.getState().id));
    try {
      manager.createSession();
    } catch (error) {
      callbacks(error);
    } finally {
      waiting.open();
    }
  });

  manager.dispose();
  manager.dispose();
  await waiting.wait;
  await Promise.all([firstRun, secondRun]);

  expect(callbacks.mock.calls).toEqual([[[], false], [expect.any(Error)]]);
  expect(transport.mock.calls.map(([, { signal }]) => signal.aborted)).toEqual([true, true]);
  for (const session of [first, second]) {
    expect(manager.getSession(session.getState().id)).toBeUndefined();
    expect(session.getState().messages[1]).toMatchObject({ status: 'cancelled' });
  }
  expect(() => manager.createSession()).toThrow('disposed');
});

test('retains the registration when a managed session is disposed directly', async () => {
  const transport = vi.fn<RuntimeTransport>();
  const manager = createSessionManager(transport);
  const session = manager.createSession();
  const id = session.getState().id;
  session.dispose();

  expect(manager.getSession(id)).toBe(session);
  await session.send('Ignored');
  expect(transport).not.toHaveBeenCalled();
  expect(manager.removeSession(id)).toBe(true);
  expect(manager.getSessions()).toEqual([]);
  manager.dispose();
});

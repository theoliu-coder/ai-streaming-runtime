import { expect, test } from 'vitest';

import { initialRuntimeState, transitionRuntimeState } from './runtime-fsm.js';
import type { RuntimeEvent } from './runtime-types.js';

const start = { event: 'start' } as const;
const connecting = transitionRuntimeState(initialRuntimeState, start);
const delta = { event: 'delta', data: { text: ' Hello' } } as const;
const streaming = transitionRuntimeState(connecting, delta);
const done = {
  event: 'done',
  data: {
    finishReason: 'stop',
    model: 'mock-model',
    usage: { promptTokens: 0, completionTokens: null, totalTokens: null },
  },
} as const;
const error = new Error('Transport failed.', { cause: new Error('Connection lost.') });
const failed = { event: 'failed', error } as const;
const cancelled = { event: 'cancelled' } as const;
const nonStartEvents: RuntimeEvent[] = [delta, done, cancelled, failed];

test('starts from an empty idle snapshot and ignores events before start', () => {
  expect(initialRuntimeState).toEqual({ status: 'idle', text: '', completion: null, error: null });
  expect(connecting).toEqual({ ...initialRuntimeState, status: 'connecting' });
  for (const event of nonStartEvents) {
    expect(transitionRuntimeState(initialRuntimeState, event)).toBe(initialRuntimeState);
  }
});

test('accumulates the first and subsequent deltas without changing earlier snapshots', () => {
  const next = transitionRuntimeState(streaming, { event: 'delta', data: { text: '\nworld ' } });

  expect(connecting).toEqual({ status: 'connecting', text: '', completion: null, error: null });
  expect(streaming).toEqual({ ...connecting, status: 'streaming', text: ' Hello' });
  expect(next).toEqual({ ...streaming, text: ' Hello\nworld ' });
});

test.each([{ state: connecting }, { state: streaming }])(
  'accepts completion from $state.status and preserves completion data',
  ({ state }) => {
    const next = transitionRuntimeState(state, done);

    expect(next).toEqual({ ...state, status: 'completed', completion: done.data });
    expect(next.completion).toBe(done.data);
  },
);

test.each([{ state: connecting }, { state: streaming }])(
  'cancels from $state.status and preserves text',
  ({ state }) => {
    expect(transitionRuntimeState(state, cancelled)).toEqual({ ...state, status: 'cancelled' });
  },
);

test.each([{ state: connecting }, { state: streaming }])(
  'fails from $state.status and preserves text and the original error',
  ({ state }) => {
    const next = transitionRuntimeState(state, failed);

    expect(next).toEqual({ ...state, status: 'failed', error });
    expect(next.error).toBe(error);
  },
);

test('ignores repeated starts during an active task', () => {
  expect(transitionRuntimeState(connecting, start)).toBe(connecting);
  expect(transitionRuntimeState(streaming, start)).toBe(streaming);
});

test.each([done, cancelled, failed])(
  'ignores late events and resets task data when restarting after $event',
  (event) => {
    const terminal = transitionRuntimeState(streaming, event);

    for (const lateEvent of nonStartEvents) {
      expect(transitionRuntimeState(terminal, lateEvent)).toBe(terminal);
    }
    expect(transitionRuntimeState(terminal, start)).toEqual(connecting);
  },
);

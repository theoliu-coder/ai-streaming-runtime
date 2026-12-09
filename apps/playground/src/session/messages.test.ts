import { expect, test } from 'vitest';

import { initialRuntimeState } from '../runtime/runtime-fsm.js';
import type { CompletionData, RuntimeState } from '../runtime/runtime-types.js';
import { buildConversationContext, createMessagePair, updateAssistantMessage } from './messages.js';

const completion: CompletionData = {
  finishReason: 'stop',
  model: 'mock-model',
  usage: { promptTokens: 0, completionTokens: null, totalTokens: null },
};
const error = new Error('Transport failed.');

function turn(id: string, text = 'Question') {
  const userId = `user-${id}`;
  const messageId = `assistant-${id}`;
  const requestId = `request-${id}`;
  return {
    pair: createMessagePair(text, { userId, assistantId: messageId, requestId }),
    target: { messageId, requestId },
  };
}

function completed(text: string): RuntimeState {
  return { status: 'completed', text, completion, error: null };
}

test('creates a user message and an empty assistant placeholder with caller-supplied IDs', () => {
  const { pair } = turn('first', '  Question\n');
  expect(pair).toEqual([
    { id: 'user-first', role: 'user', text: '  Question\n' },
    {
      id: 'assistant-first',
      role: 'assistant',
      requestId: 'request-first',
      status: 'connecting',
      text: '',
      completion: null,
      error: null,
    },
  ]);
});

test.each([
  completed(' Partial\n answer '),
  { status: 'cancelled', text: ' Partial\n answer ', completion: null, error: null },
  { status: 'failed', text: ' Partial\n answer ', completion: null, error },
] satisfies RuntimeState[])(
  'applies the cumulative $status snapshot and shares unaffected messages',
  (state) => {
    const { pair, target } = turn('first');
    const second = turn('second');
    const history = [...pair, ...second.pair];
    const streaming = updateAssistantMessage(history, target, {
      status: 'streaming',
      text: ' Partial',
      completion: null,
      error: null,
    });

    const next = updateAssistantMessage(streaming, target, state);

    expect(next[1]).toEqual({ ...pair[1], ...state });
    expect(next[0]).toBe(pair[0]);
    expect(next[3]).toBe(second.pair[1]);
    expect(history[1]).toBe(pair[1]);
    expect(streaming[1]).toMatchObject({ status: 'streaming', text: ' Partial' });
    expect(pair[1]).toMatchObject({ status: 'connecting', text: '' });
    const assistant = next[1];
    if (assistant?.role !== 'assistant') throw new Error('Expected an assistant message.');
    expect(assistant.completion).toBe(state.completion);
    expect(assistant.error).toBe(state.error);
  },
);

test('retains the same history for a missing target, wrong role, stale request, or idle snapshot', () => {
  const { pair, target } = turn('first');
  const state = completed('Reply');

  expect(updateAssistantMessage(pair, { ...target, messageId: 'missing' }, state)).toBe(pair);
  expect(updateAssistantMessage(pair, { ...target, messageId: pair[0].id }, state)).toBe(pair);
  expect(updateAssistantMessage(pair, { ...target, requestId: 'stale' }, state)).toBe(pair);
  expect(updateAssistantMessage(pair, target, initialRuntimeState)).toBe(pair);
});

test('builds context from complete valid pairs and appends the current user exactly once', () => {
  const first = turn('first', 'First question');
  const cancelled = turn('cancelled');
  const failed = turn('failed');
  const blank = turn('blank');
  const pending = turn('pending');
  const streaming = turn('streaming');
  const last = turn('last', 'Last question');
  const [current] = turn('current', 'Follow-up').pair;
  const firstAnswer = '  first\n    reply\n ';
  const history = [
    ...updateAssistantMessage(first.pair, first.target, completed(firstAnswer)),
    ...updateAssistantMessage(cancelled.pair, cancelled.target, {
      status: 'cancelled',
      text: 'Partial',
      completion: null,
      error: null,
    }),
    ...updateAssistantMessage(failed.pair, failed.target, {
      status: 'failed',
      text: 'Partial',
      completion: null,
      error,
    }),
    ...updateAssistantMessage(blank.pair, blank.target, completed(' \n\t ')),
    ...pending.pair,
    ...updateAssistantMessage(streaming.pair, streaming.target, {
      status: 'streaming',
      text: 'Partial',
      completion: null,
      error: null,
    }),
    ...updateAssistantMessage(last.pair, last.target, completed('Last reply')),
  ];

  expect(buildConversationContext(history, current)).toEqual([
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: firstAnswer },
    { role: 'user', content: 'Last question' },
    { role: 'assistant', content: 'Last reply' },
    { role: 'user', content: 'Follow-up' },
  ]);
  expect(history).toHaveLength(14);
});

test('rejects ambiguous history rather than guessing which messages form a turn', () => {
  const { pair } = turn('first');
  const current = turn('current').pair[0];

  expect(() => buildConversationContext([pair[0]], current)).toThrow('message pairs');
  expect(() => buildConversationContext([pair[1], pair[0]], current)).toThrow('message pairs');
  expect(() => buildConversationContext([...pair, ...pair], current)).toThrow('message pairs');
  expect(() => buildConversationContext(pair, pair[0])).toThrow('message pairs');
  expect(() => buildConversationContext([], { ...current, text: ' \n ' })).toThrow('blank');
});

test('keeps oversized completed text intact for the caller to handle', () => {
  const { pair, target } = turn('first');
  const text = 'x'.repeat(4001);
  const history = updateAssistantMessage(pair, target, completed(text));
  const [current] = turn('current').pair;

  expect(buildConversationContext(history, current)[1]).toEqual({
    role: 'assistant',
    content: text,
  });
});

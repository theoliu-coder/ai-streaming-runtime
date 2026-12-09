import { expect, test, vi } from 'vitest';

import { initialRuntimeState, transitionRuntimeState } from './runtime-fsm.js';
import { createRuntimeSubscriptions } from './runtime-subscriptions.js';

const state = transitionRuntimeState(initialRuntimeState, { event: 'start' });

test('synchronously delivers the supplied snapshot to each subscriber without an initial notification', () => {
  const subscriptions = createRuntimeSubscriptions();
  const first = vi.fn();
  const second = vi.fn();
  subscriptions.subscribe(first);
  subscriptions.subscribe(second);
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();

  subscriptions.notify(state);

  expect(first).toHaveBeenCalledExactlyOnceWith(state);
  expect(second).toHaveBeenCalledExactlyOnceWith(state);
  expect(first.mock.calls[0]?.[0]).toBe(state);
});

test('deduplicates subscriptions and does not let stale handles cancel a new registration', () => {
  const subscriptions = createRuntimeSubscriptions();
  const subscriber = vi.fn();
  const unsubscribe = subscriptions.subscribe(subscriber);
  expect(subscriptions.subscribe(subscriber)).toBe(unsubscribe);
  subscriptions.notify(state);
  expect(subscriber).toHaveBeenCalledTimes(1);

  unsubscribe();
  unsubscribe();
  subscriptions.notify(state);
  expect(subscriber).toHaveBeenCalledTimes(1);

  subscriptions.subscribe(subscriber);
  unsubscribe();
  subscriptions.notify(state);
  expect(subscriber).toHaveBeenCalledTimes(2);
});

test('isolates a synchronous subscriber exception', () => {
  const subscriptions = createRuntimeSubscriptions();
  const subscriber = vi.fn();
  subscriptions.subscribe(() => {
    throw new Error('Subscriber failed.');
  });
  subscriptions.subscribe(subscriber);

  expect(() => subscriptions.notify(state)).not.toThrow();
  expect(subscriber).toHaveBeenCalledExactlyOnceWith(state);
});

test('skips removed registrations and defers new and renewed registrations to the next notification', () => {
  const subscriptions = createRuntimeSubscriptions();
  const added = vi.fn();
  const renewed = vi.fn();
  const removed = vi.fn();
  const first = vi.fn();
  const unsubscribeFirst = subscriptions.subscribe(() => {
    first();
    unsubscribeFirst();
    unsubscribeRemoved();
    unsubscribeRenewed();
    subscriptions.subscribe(added);
    subscriptions.subscribe(renewed);
  });
  const unsubscribeRemoved = subscriptions.subscribe(removed);
  const unsubscribeRenewed = subscriptions.subscribe(renewed);

  subscriptions.notify(state);
  expect(first).toHaveBeenCalledTimes(1);
  expect(removed).not.toHaveBeenCalled();
  expect(added).not.toHaveBeenCalled();
  expect(renewed).not.toHaveBeenCalled();

  subscriptions.notify(state);
  expect(first).toHaveBeenCalledTimes(1);
  expect(removed).not.toHaveBeenCalled();
  expect(added).toHaveBeenCalledExactlyOnceWith(state);
  expect(renewed).toHaveBeenCalledExactlyOnceWith(state);
});

test('clears pending notifications without affecting a separate instance', () => {
  const subscriptions = createRuntimeSubscriptions();
  const other = createRuntimeSubscriptions();
  const subscriber = vi.fn();
  subscriptions.subscribe(() => subscriptions.clear());
  const unsubscribe = subscriptions.subscribe(subscriber);
  other.subscribe(subscriber);

  subscriptions.notify(state);
  subscriptions.notify(state);
  expect(subscriber).not.toHaveBeenCalled();

  subscriptions.subscribe(subscriber);
  unsubscribe();
  subscriptions.notify(state);
  expect(subscriber).toHaveBeenCalledTimes(1);
  other.notify(state);
  expect(subscriber).toHaveBeenCalledTimes(2);
});

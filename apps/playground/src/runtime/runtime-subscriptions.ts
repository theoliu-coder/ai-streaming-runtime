import type { RuntimeState } from './runtime-types.js';

export function createRuntimeSubscriptions<State = RuntimeState>() {
  type StateSubscriber = (state: State) => void;
  // 取消函数也标识本次注册，避免旧句柄影响同一函数的新注册。
  const subscribers = new Map<StateSubscriber, () => void>();

  function subscribe(subscriber: StateSubscriber): () => void {
    const existing = subscribers.get(subscriber);
    if (existing) return existing;

    const unsubscribe = () => {
      if (subscribers.get(subscriber) === unsubscribe) subscribers.delete(subscriber);
    };
    subscribers.set(subscriber, unsubscribe);
    return unsubscribe;
  }

  function notify(state: State, isCurrent?: () => boolean): void {
    // 以本轮开始时的注册为准，跳过中途取消的注册。
    for (const [subscriber, registration] of [...subscribers]) {
      if (isCurrent && !isCurrent()) break;
      if (subscribers.get(subscriber) !== registration) continue;
      try {
        subscriber(state);
      } catch {
        // 订阅者的同步异常不影响同一轮其他通知或运行时调用方。
      }
    }
  }

  function clear(): void {
    subscribers.clear();
  }

  return { subscribe, notify, clear };
}

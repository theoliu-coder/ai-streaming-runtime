import type { ConversationMessage } from '../conversation.js';
import { initialRuntimeState, transitionRuntimeState } from './runtime-fsm.js';
import { createRuntimeSubscriptions } from './runtime-subscriptions.js';
import type { RuntimeEvent, RuntimeState, RuntimeTransport } from './runtime-types.js';

export function createRuntime(transport: RuntimeTransport) {
  const subscriptions = createRuntimeSubscriptions();
  let state: RuntimeState = initialRuntimeState;
  let active: AbortController | null = null;
  let disposed = false;

  function update(event: RuntimeEvent): void {
    const next = transitionRuntimeState(state, event);
    if (next === state) return;
    state = next;
    // 同步回调可能已提交更新的快照，此时停止交付旧快照。
    if (!disposed) subscriptions.notify(next, () => !disposed && state === next);
  }

  function finish(task: AbortController, event: RuntimeEvent): void {
    if (active !== task) return;
    // 终态回调可以立即启动新任务。
    active = null;
    update(event);
  }

  /** 等待本次消费收尾。任务失败通过状态交付，重复启动或销毁后启动直接返回。 */
  async function start(messages: readonly ConversationMessage[]): Promise<void> {
    if (disposed || active) return;

    const task = new AbortController();
    active = task;
    update({ event: 'start' });
    if (active !== task) return;

    let completion: Extract<RuntimeEvent, { event: 'done' }> | undefined;
    try {
      const iterator = transport(messages, { signal: task.signal })[Symbol.asyncIterator]();
      // 自定义传输可能在创建迭代器时同步取消，失效任务无需发起读取。
      if (active !== task) {
        await iterator.return?.();
        return;
      }
      for await (const event of { [Symbol.asyncIterator]: () => iterator }) {
        if (active !== task) return;
        if (event.event === 'done') {
          completion = event;
          break;
        }
        update(event);
        if (active !== task) return;
      }
      if (active !== task) return;
      if (!completion) throw new Error('The transport ended before a done event.');
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error('The transport failed.', { cause });
      finish(task, { event: 'failed', error });
      return;
    }

    // 先等待迭代器关闭，再交付完成状态。
    finish(task, completion);
  }

  function cancel(): void {
    const task = active;
    if (!task) return;
    try {
      finish(task, { event: 'cancelled' });
    } finally {
      task.abort();
    }
  }

  function getState(): RuntimeState {
    return state;
  }

  function subscribe(subscriber: (state: RuntimeState) => void): () => void {
    return disposed ? () => {} : subscriptions.subscribe(subscriber);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    subscriptions.clear();
    cancel();
  }

  return { start, cancel, getState, subscribe, dispose };
}

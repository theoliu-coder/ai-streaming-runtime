import type { RuntimeEvent, RuntimeState } from './runtime-types.js';

export const initialRuntimeState = {
  status: 'idle',
  text: '',
  completion: null,
  error: null,
} as const satisfies RuntimeState;

/** 忽略非法转换并返回原快照。调用方负责过滤其他请求的事件。 */
export function transitionRuntimeState(state: RuntimeState, event: RuntimeEvent): RuntimeState {
  const isActive = state.status === 'connecting' || state.status === 'streaming';

  if (event.event === 'start') {
    return isActive ? state : { ...initialRuntimeState, status: 'connecting' };
  }
  if (!isActive) return state;

  switch (event.event) {
    case 'delta':
      return { ...state, status: 'streaming', text: state.text + event.data.text };
    case 'done':
      return { ...state, status: 'completed', completion: event.data };
    case 'cancelled':
      return { ...state, status: 'cancelled' };
    case 'failed':
      return { ...state, status: 'failed', error: event.error };
  }
}

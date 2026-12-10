import type { RuntimeTransport } from '../runtime/runtime-types.js';
import { createSession } from './session.js';
import type { SessionId } from './session-types.js';

type Session = ReturnType<typeof createSession>;

/** 管理会话注册关系，并负责销毁所属实例。 */
export function createSessionManager(transport: RuntimeTransport) {
  const sessions = new Map<SessionId, Session>();
  let sequence = 0n;
  let disposed = false;

  function registerSession(): Session {
    if (disposed) throw new Error('The session manager has been disposed.');

    const id = `session-${++sequence}`;
    const session = createSession(id, transport);
    sessions.set(id, session);
    return session;
  }

  function getSession(id: SessionId): Session | undefined {
    return sessions.get(id);
  }

  function getSessions(): readonly Session[] {
    return [...sessions.values()];
  }

  function removeSession(id: SessionId): boolean {
    const session = sessions.get(id);
    if (!session) return false;

    // AbortSignal 的回调可能同步读取或修改注册表。
    sessions.delete(id);
    session.dispose();
    return true;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    const owned = getSessions();
    sessions.clear();
    for (const session of owned) session.dispose();
  }

  return { createSession: registerSession, getSession, getSessions, removeSession, dispose };
}

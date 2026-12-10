# Runtime Core

The framework-independent Runtime lives in `apps/playground/src/runtime`. Stage 3 manages one current streaming task per instance. Stage 4 will add session and request management.

| Module                     | Responsibility                                                              |
| -------------------------- | --------------------------------------------------------------------------- |
| `runtime-types.ts`         | Defines the task snapshot, runtime events, and injected transport contract. |
| `runtime-fsm.ts`           | Computes the next snapshot from the current snapshot and an event.          |
| `runtime-subscriptions.ts` | Delivers snapshots synchronously and manages subscriber registrations.      |
| `runtime.ts`               | Owns task identity, cancellation, event consumption, and disposal.          |

The [streaming transport](./streaming-transport.md) owns the HTTP request, response validation, and network resources. Runtime reuses its typed `delta` and `done` events, including model and nullable token usage, and adds `start`, `cancelled`, and `failed` events. A `RuntimeState` snapshot contains the status and accumulated text, completion data only when completed, and an error only when failed. Snapshot fields are shallow readonly in TypeScript. Completion data and Error instances are shared by reference and should be treated as immutable by consumers.

## State transitions

The initial state is `idle` with empty text and no completion or error. A dash means the event is ignored, the previous snapshot is retained, and no notification is sent.

| Current status                     | `start`      | `delta`     | `done`      | `cancelled` | `failed` |
| ---------------------------------- | ------------ | ----------- | ----------- | ----------- | -------- |
| `idle`                             | `connecting` | —           | —           | —           | —        |
| `connecting`                       | —            | `streaming` | `completed` | `cancelled` | `failed` |
| `streaming`                        | —            | `streaming` | `completed` | `cancelled` | `failed` |
| `completed`, `cancelled`, `failed` | `connecting` | —           | —           | —           | —        |

Starting clears previous task data. Deltas append text without trimming. Completion, cancellation, and failure retain accumulated text.

## In-repository API

Create an instance with `createRuntime(transport)`. The injected transport receives `(messages: readonly ConversationMessage[], { signal })` and returns an async iterable of typed `delta` and `done` events. Use `createRuntime(streamChatEvents)` for the existing chat endpoint. The Playground submits a single user message. The Runtime forwards the supplied conversation without building or retaining history.

- `start(messages): Promise<void>` waits for consumption and iterator cleanup. Completion and task failures are reported through state. A fulfilled promise alone does not indicate success. Calls during an active task or after disposal resolve without starting work.
- `getState()` returns the current snapshot, including after disposal.
- `subscribe(callback)` returns an idempotent unsubscribe function. Use `getState()` to obtain the initial snapshot.
- `cancel()` synchronously commits `cancelled`, preserves partial output, and then aborts the old task's signal. A new task may start immediately. With no active task it has no effect.
- `dispose()` clears subscribers before cancelling active work and is idempotent. Disposal emits no notification. Later subscriptions return a no-op unsubscribe function.

## Notifications and task lifetime

A controller identifies each task. Events and errors from an old task cannot update a replacement. Runtime stops at the first `done`, waits for the iterator to close, then publishes completion if that task is still current. Cancellation during closing takes priority over the pending completion. EOF without a `done` fails the task. Existing Error instances, including transport timeouts, are preserved. Other thrown values are wrapped with their original value as the cause.

Notifications are synchronous and follow registration order. Duplicate registrations of the same callback share one unsubscribe handle. A renewed registration gets a new handle. Removed registrations are skipped during a notification, and new registrations do not join that notification. If a callback synchronously causes a newer state or disposes the instance, delivery of the old snapshot stops. Synchronous callback errors are isolated. Subscribers handle rejections from their own async work.

Runtime owns the controller and logical task identity. The injected transport owns its network resources and should acquire them lazily, check for an aborted signal before starting work, and release its resources on read failure and cancellation. A rejected `next()` does not trigger an automatic iterator `return()`. A transport that ignores the signal can leave an old `start()` pending even though it can no longer update state.

If a custom transport factory or iterator creation synchronously cancels the task, Runtime skips the first `next()` and invokes the iterator's `return()` when provided. Once a read has started, interruption still depends on the transport's cancellation support.

Runtime awaits that close attempt. A synchronous throw or rejection from closing a stale iterator cannot replace the current task's state. A missing `return()` leaves cleanup to the transport, and a close that never settles can keep the old `start()` or Session `send()` pending.

## Session request identity

Each `createSession(id, transport)` owns one Runtime. A send validates the input and builds context before committing the message pair. For each accepted turn, the Session derives a request ID from its ID and a local sequence number, then derives message IDs from the request ID and role. The first snapshot is delivered after Runtime establishes task identity and before transport consumption begins. The Session releases its active request association before terminal notifications. Runtime filters stale work by controller identity, while the Session projects each current snapshot onto its associated assistant message.

Session IDs are caller-supplied. Separate instances remain isolated even with the same ID, but their derived IDs can repeat. A Session Manager must enforce unique IDs for the instances it tracks, own their disposal, and invalidate old references or pending work before reusing an ID. A recreated Session starts its sequence over, so avoid reuse wherever consumers retain old snapshots or treat derived IDs as durable keys.

Pre-start input or context errors reject `send()` without committing a turn. Once accepted, the result is reported in the assistant snapshot. Duplicate sends and sends after disposal resolve without starting work. Disposal cancels the active reply without notifying Session subscribers and leaves the final snapshot available through `getState()`.

## Managing multiple sessions

`createSessionManager(transport)` owns a collection of independent sessions. Its `createSession()` registers a blank session and assigns a monotonically increasing ID within that manager. Removed IDs are never reused by that manager. Separate managers may generate the same IDs, so keep session selection and derived message or request keys scoped to their manager.

- `getSession(id)` returns the registered instance or `undefined`. `getSessions()` returns a fresh array of registered instances in creation order.
- `removeSession(id)` unregisters the session before disposing it. It returns `false` if the ID is absent and `true` on removal.
- `dispose()` permanently closes the manager, empties the collection, and disposes all owned sessions. It is safe to call repeatedly. Later creation throws, and lookups and removals behave as they do for an empty collection.

Use the manager to remove a managed session. Calling `session.dispose()` directly stops that instance, but its registration remains until removal or manager disposal. Keep the selected session ID in the application. Selection changes leave background requests running. Read the collection after registration changes and subscribe to individual sessions for their state updates.

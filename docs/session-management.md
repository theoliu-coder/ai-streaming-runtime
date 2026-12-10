# Session Management

`apps/playground/src/session` manages conversations independently of Vue. Each Session owns one [Runtime](./runtime-core.md) and allows one active task. A Manager owns a collection of Sessions that can generate concurrently without sharing history or cancellation signals.

## Messages and context

`ConversationMessage` contains only `role` and `content` for transport. `ChatMessage` also carries local identity and, for assistant replies, the request ID, progress, completion data, or error. Each accepted turn appends a user message and an assistant placeholder. Runtime snapshots replace the corresponding assistant message with cumulative text and state. Each update shallow-copies the message list, shares unaffected messages, and preserves the original completion and error references.

Context includes each complete, non-blank user and assistant pair whose assistant reply completed successfully. Cancelled, failed, unfinished, and blank-reply turns stay in the interface but are excluded as a pair. The current user message is appended once. History is sent in order and valid assistant text preserves whitespace and line breaks.

## Session API

`createSession(id, transport)` accepts a caller-provided Session ID and an injected transport. The request ID combines the Session ID and a per-session turn number. Message IDs append the role to the request ID. Separately constructed instances can share an ID and remain isolated, but their derived IDs can repeat.

| Method                | Contract                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `send(prompt)`        | Trims and validates the prompt, then builds context before committing a pair. Invalid input or context rejects the promise without committing. Accepted sends wait for Runtime consumption and cleanup. Completion, failure, and cancellation are reported in the assistant snapshot. Duplicate sends during an active task and sends after disposal resolve without starting work. |
| `cancel()`            | Cancels the active task and preserves partial text.                                                                                                                                                                                                                                                                                                                                 |
| `getState()`          | Returns the current snapshot, including after disposal.                                                                                                                                                                                                                                                                                                                             |
| `subscribe(callback)` | Delivers subsequent snapshots synchronously and returns an unsubscribe function. Read the initial snapshot separately. A newer snapshot supersedes a notification in progress. Subscriptions after disposal have no effect.                                                                                                                                                         |
| `dispose()`           | Clears subscribers, marks any active reply cancelled without notifying subscribers, and disposes the owned Runtime. Repeated calls have no effect.                                                                                                                                                                                                                                  |

A request is associated with its assistant message before the first notification. Runtime filters stale work by task identity. Session releases the active request association before terminal notifications so a subscriber can start the next turn immediately. Custom transports must follow the [Runtime cancellation and cleanup contract](./runtime-core.md#notifications-and-task-lifetime). An uncooperative transport can leave an old `send()` pending.

## Manager and Playground

`createSessionManager(transport)` exposes `createSession()`, `getSession(id)`, `getSessions()`, `removeSession(id)`, and `dispose()`. IDs increase within a Manager and are never reused by it. Scope IDs and derived keys to their Manager. Lookup returns `undefined` when absent. Collection reads return a fresh array in creation order. Removal returns `false` for an absent ID and otherwise unregisters and disposes the Session. Directly disposing a managed Session leaves its registration in place until Manager removal or disposal.

Manager disposal closes registration and clears the collection before disposing each Session in turn. A custom synchronous abort callback holding a reference to a Session that has yet to be disposed can still call `send()` in that window. That Session is disposed before the Manager returns. Manager disposal is idempotent and later creation throws.

The Playground keeps selection and drafts in the component. It refreshes the ID list after creation or removal. On selection changes it unsubscribes from the prior Session, clears the draft, and reads and subscribes to the newly selected Session. Switching leaves background tasks running. Removing the selected Session selects the first remaining one, or shows the create-session action when the list is empty. Component unmount disposes the Manager and all its remaining Sessions.

## Input and storage limits

The server enforces the [HTTP input limits](./streaming-protocol.md). A completed history can exceed the per-message, combined content, message count, or JSON body limits. Failed turns are excluded from future requests, while the completed history that triggered the limit remains. Later sends in the same Session can therefore continue failing. Start a new Session to continue without that history. The application keeps conversations in memory and does not truncate or compress context automatically.

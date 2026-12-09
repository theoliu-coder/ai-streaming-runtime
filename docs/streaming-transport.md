# Client streaming transport

The Playground sends `POST /api/chat/stream` through the Vite development proxy. Express calls DeepSeek and relays SSE. For wire format, server error codes and server timeouts, see the [streaming protocol](./streaming-protocol.md).

| Module              | Responsibility                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `stream-chat.ts`    | Sends the request, checks the HTTP response and SSE media type, then decodes response bytes incrementally as UTF-8. |
| `sse-parser.ts`     | Assembles SSE frames from decoded text and leaves event data as strings. Each stream uses a fresh parser.           |
| `chat-events.ts`    | Parses JSON and validates the shape of `delta`, `done`, and `error` events.                                         |
| `chat-transport.ts` | Coordinates the request deadline, cancellation, errors, and stream termination.                                     |

The [Runtime Core](./runtime-core.md) consumes validated events and publishes snapshots. The Playground renders those snapshots and delegates Start, Stop, and unmount cleanup to the Runtime.

## Public interface

```ts
streamChatEvents(
  messages: readonly ConversationMessage[],
  options?: { signal?: AbortSignal; timeoutMs?: number },
): AsyncGenerator<ChatTransportEvent, void, void>
```

Each `ConversationMessage` has a `role` of `user` or `assistant` and string `content`. The request body is `{ messages }`. The server validates order and size.

Consume the generator with `for await...of`. It yields `delta` events in arrival order, preserving whitespace, followed on success by one `done` event with the model and nullable token counts. The first valid terminal frame stops processing subsequent frames. A valid SSE `error` throws immediately. On `done`, the transport closes the underlying iterator and releases resources before yielding the completion event. Cancellation or a client deadline that fires while the iterator is closing can take precedence over the pending `done`. EOF before a valid `done` raises `STREAM_INTERRUPTED`.

## Cancellation and errors

An invalid `timeoutMs` throws a `RangeError` when iteration starts. This option validation error sits outside the `ChatTransportError` categories below. The value must be an integer from 1 to 2,147,483,647 milliseconds.

The client deadline defaults to 130 seconds and includes waiting for response headers and body chunks. Supply an external `AbortSignal` for cancellation. The Runtime supplies a task-specific signal when used from the Playground.

The reader is cancelled on early exit and its lock is released. The transport also clears its timer, detaches the external abort listener, and finishes the parser. Abort and timeout release active resources even while iteration is paused at a yield. An iterator abandoned without an explicit return or abort is bounded by the request deadline.

| `ChatTransportError.kind` | Meaning                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `cancelled`               | External signal aborted the request.                                                                   |
| `timeout`                 | Client deadline expired.                                                                               |
| `network`                 | Fetch or body reading failed.                                                                          |
| `http`                    | A non-success HTTP response. The error retains the HTTP status and a valid server code when available. |
| `protocol`                | Missing body, wrong media type, unknown event, invalid JSON or payload, or premature EOF.              |
| `server`                  | A valid SSE `error` event. Its server code and message are preserved.                                  |

An upstream timeout reported by the server stays an HTTP or SSE business error. The Playground displays the timeout message for both the server's `UPSTREAM_TIMEOUT` code and the client timeout.

## Limits

The Playground has one active request and keeps no conversation history. Output is plain text and updates on each delta. Automatic retries, session management, render scheduling, and observability are planned. Complex backpressure and connection teardown remain outside the current tests. The SDK consumes upstream `[DONE]` internally, so the client can verify the application's `done` event but cannot independently verify the upstream sentinel.

# Chat streaming protocol

Send `POST /api/chat/stream` with `Content-Type: application/json` and a JSON object containing only `messages`. Each item must contain only `role` and `content`. The previous `{ "prompt": "..." }` format returns HTTP 400.

- Send 1 to 21 messages in alternating `user`, `assistant` order, starting and ending with `user`. A single user message is valid. Multi-turn requests contain up to 10 complete history turns followed by the new user message.
- Content must be a non-blank string. Each message is limited to 4,000 UTF-16 code units. User content is trimmed before measuring and forwarding. Assistant content is measured and forwarded as received, including whitespace and line breaks.
- The combined forwarded content is limited to 12,000 UTF-16 code units. The existing 16 KiB JSON request body limit also applies, including field names and JSON escaping. Non-ASCII content can reach the byte limit first.
- Schema violations return HTTP 400 `INVALID_REQUEST`. Bodies exceeding the byte limit return HTTP 413 `PAYLOAD_TOO_LARGE`. In both cases the server skips the model call. The endpoint forwards the full validated array without truncating history.

```bash
curl -N -i http://127.0.0.1:3000/api/chat/stream -H 'Content-Type: application/json' --data '{"messages":[{"role":"user","content":"Count from one to five."}]}'
```

To exercise the development proxy, use the URL printed by Vite, typically `http://localhost:5173`. Browser clients can use streaming `fetch` with POST.

## SSE response

Once the SDK establishes the upstream stream, the server flushes HTTP 200 with these headers:

| Header            | Value                              |
| ----------------- | ---------------------------------- |
| Content-Type      | `text/event-stream; charset=utf-8` |
| Cache-Control     | `no-cache, no-transform`           |
| X-Accel-Buffering | `no`                               |

Each event consists of an `event:` line, one JSON `data:` line and a blank line. Network reads can split or combine frames.

```text
event: delta
data: {"text":"Hello"}

event: delta
data: {"text":" world\n"}

event: done
data: {"finishReason":"stop","model":"deepseek-flash","usage":{"promptTokens":null,"completionTokens":null,"totalTokens":null}}

```

- `delta` carries new text and preserves spaces and line breaks. Empty increments and reasoning text are omitted.
- `done` ends a successful response. The server requires upstream iteration to finish with `finish_reason: "stop"` and non-blank text. The payload contains the model and token counts, including counts from a separate usage chunk with no choices. Missing or invalid counts are `null`.
- `error` ends a failed stream. Any preceding deltas are partial output. The route sends at most one terminal event. A client should consider EOF without `done` or `error` inconclusive.

```text
event: error
data: {"error":{"code":"UPSTREAM_STREAM_INTERRUPTED","message":"The upstream stream ended unexpectedly."}}

```

## Errors

Before SSE headers are sent, the API returns HTTP JSON with an `error` object containing `code` and `message`. After headers are sent, HTTP status remains 200 and the same object is carried in an SSE `error` event.

| HTTP status before SSE | Error codes                                         |
| ---------------------- | --------------------------------------------------- |
| 400                    | `INVALID_REQUEST`, `INVALID_JSON`                   |
| 413                    | `PAYLOAD_TOO_LARGE`                                 |
| 415                    | `UNSUPPORTED_ENCODING`                              |
| 429                    | `UPSTREAM_RATE_LIMITED`                             |
| 500                    | `INTERNAL_ERROR`, including a missing local API key |
| 502                    | `UPSTREAM_CONNECTION_ERROR`, `UPSTREAM_ERROR`       |
| 504                    | `UPSTREAM_TIMEOUT`                                  |

Stream-specific failures use `UPSTREAM_STREAM_INTERRUPTED`, `MODEL_RESPONSE_TRUNCATED`, `MODEL_RESPONSE_INCOMPLETE`, `EMPTY_MODEL_RESPONSE` or `INVALID_MODEL_RESPONSE`. Other upstream or internal failures that occur during streaming use their corresponding error codes from the table.

## Cancellation and timeouts

The server passes an abort signal to the SDK and aborts upstream when the downstream response closes early. A disconnected client receives no terminal event. The SDK request timeout defaults to 30 seconds with retries disabled. The route also applies a 120-second deadline covering upstream setup, streaming and waits for downstream drain. A timeout returns HTTP 504 JSON before SSE starts or an SSE `UPSTREAM_TIMEOUT` error after it starts.

The server waits for `drain` when a write signals backpressure. Complex backpressure, extreme connection teardown and broad race coverage remain outside current acceptance. The SDK consumes upstream `[DONE]` internally, and the route cannot explicitly verify its presence. A clean upstream EOF after `stop` may currently produce `done` even if the upstream sentinel is missing.

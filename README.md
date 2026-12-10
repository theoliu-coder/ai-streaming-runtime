# AI Streaming Runtime + Observability

[简体中文](./README.zh-CN.md)

A TypeScript monorepo building a reusable streaming runtime and observability SDK for frontend AI applications. The goal is to give developers a consistent way to consume model responses, manage request lifecycles, update interfaces efficiently, and diagnose latency and failures.

**Current status.** Stage 4 supports multi-turn chat and independent in-memory sessions in the Vue Playground. Replies stream through the Express SSE endpoint and display the model and token usage when complete. Background sessions can keep generating while you switch conversations.

## Quick Start

You need Corepack and a Node.js version matching the applications' requirements: `^22.22.2 || ^24.15.0 || >=26.0.0`. The workspace pins pnpm `10.34.9`.

From the repository root:

```bash
corepack enable
pnpm install --frozen-lockfile
```

Create `apps/server/.env` before starting the server:

```dotenv
DEEPSEEK_API_KEY=your_deepseek_api_key
```

Use a DeepSeek API key with access to `deepseek-flash`. Keep it server-side and out of Git. Live model requests may incur charges.

Start the Express server from the repository root. It listens at `http://127.0.0.1:3000`.

```bash
pnpm dev:server
```

In a second terminal at the repository root, start the Playground:

```bash
pnpm dev:web
```

Open the URL printed by Vite, usually `http://localhost:5173`. Vite forwards `/api` requests to Express during development.

Enter a prompt in the Playground to watch the reply stream in. Stop generation to keep the text received so far and send another request.

## API

| Endpoint                | Behavior                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /api/health`       | Returns HTTP 200 when the server is running. This check does not contact DeepSeek.                      |
| `POST /api/chat/stream` | Accepts a conversation such as `{"messages":[{"role":"user","content":"..."}]}` and streams SSE events. |

To try streaming directly against Express:

```bash
curl -N --fail-with-body http://127.0.0.1:3000/api/chat/stream \
  -H 'Content-Type: application/json' \
  --data '{"messages":[{"role":"user","content":"Count from one to five."}]}'
```

A successful stream emits one or more `delta` events followed by one `done` event. See the [streaming protocol](./docs/streaming-protocol.md) for event payloads, error codes, cancellation, and timeouts.

## Repository Layout

| Path              | Responsibility                                           |
| ----------------- | -------------------------------------------------------- |
| `apps/server`     | Express API, DeepSeek integration, and backend tests.    |
| `apps/playground` | Vue 3, Vite, and Element Plus development UI.            |
| `docs`            | Protocol, transport, Runtime, and Session documentation. |

Each Session owns a Runtime for its active request. The client transport validates SSE and supplies typed events.

```text
Playground → Session Manager → Session → Runtime → Client transport
Client transport → Vite development proxy → Express → DeepSeek
```

See the [Session Management guide](./docs/session-management.md), [Runtime Core guide](./docs/runtime-core.md), and [client transport guide](./docs/streaming-transport.md).

## Development

Run these commands from the repository root:

```bash
pnpm check        # Lint, format check, type checks, and tests
pnpm test         # Run the automated test suite
pnpm test:server  # Run the server tests
```

The automated tests cover SSE encoding and parsing, the streaming API, the client transport lifecycle, and Runtime and Session lifecycle behavior. HTTP integration tests use a local mock upstream, require permission to bind temporary loopback ports, and run without a real DeepSeek API key.

## Planned Work

- **Next (Stage 5).** Build a reusable Vue integration over the framework-independent core.
- **Performance.** Batch and schedule UI updates for high-frequency deltas.
- **Observability.** Collect time to first byte (TTFB), time to first token (TTFT), and request lifecycle metrics. Add tracing to diagnose latency and failures.

## License

[MIT](./LICENSE).

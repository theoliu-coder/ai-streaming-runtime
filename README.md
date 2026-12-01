# AI Streaming Runtime + Observability

[简体中文](./README.zh-CN.md)

A TypeScript monorepo building a reusable streaming runtime and observability SDK for frontend AI applications. The goal is to give developers a consistent way to consume model responses, manage request lifecycles, update interfaces efficiently, and diagnose latency and failures.

**Current status.** The Express server exposes single-turn JSON and Server-Sent Events (SSE) endpoints backed by DeepSeek. The server-side streaming transport has passed engineering acceptance. The Vue Playground demonstrates the non-streaming chat flow. The client runtime, streaming Vue integration, and SDK remain planned.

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

## API

| Endpoint                | Behavior                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `GET /api/health`       | Returns HTTP 200 when the server is running. This check does not contact DeepSeek.            |
| `POST /api/chat`        | Accepts `{"prompt":"..."}` and returns one JSON reply with model and token usage information. |
| `POST /api/chat/stream` | Accepts the same prompt object and streams SSE events.                                        |

To try streaming directly against Express:

```bash
curl -N --fail-with-body http://127.0.0.1:3000/api/chat/stream \
  -H 'Content-Type: application/json' \
  --data '{"prompt":"Count from one to five."}'
```

A successful stream emits one or more `delta` events followed by one `done` event. See the [streaming protocol](./docs/streaming-protocol.md) for event payloads, error codes, cancellation, and timeouts.

## Repository Layout

| Path              | Responsibility                                        |
| ----------------- | ----------------------------------------------------- |
| `apps/server`     | Express API, DeepSeek integration, and backend tests. |
| `apps/playground` | Vue 3, Vite, and Element Plus development UI.         |
| `docs`            | Protocol documentation.                               |

## Development

Run these commands from the repository root:

```bash
pnpm check        # Lint, format check, type checks, and tests
pnpm test         # Run the automated test suite
pnpm test:server  # Run the server tests
```

The automated tests cover SSE encoding and streaming API behavior. Integration tests use a local mock upstream, require permission to bind temporary loopback ports, and run without a real DeepSeek API key.

## Planned Work

- **Reliability.** Add client-side streaming transport, incremental SSE parsing, a common event model, and runtime state management for request lifecycles and concurrent request isolation.
- **Performance.** Batch updates and schedule rendering for incremental output in the Vue Playground.
- **Observability.** Collect time to first byte (TTFB), time to first token (TTFT), and request lifecycle metrics. Add tracing to diagnose latency and failures.

## License

[MIT](./LICENSE).

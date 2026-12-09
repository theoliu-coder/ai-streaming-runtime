# AI Streaming Runtime + Observability

[English](./README.md)

这是一个面向前端 AI 应用的 TypeScript Monorepo，目标是构建可复用的流式运行时与可观测性 SDK，帮助开发者以统一的方式消费模型响应、管理请求生命周期、高效更新界面，并定位延迟和异常。

**当前状态。** Vue Playground 通过 Express SSE 接口接收 DeepSeek 的单轮流式回复，支持增量展示、停止生成，以及完成后显示模型和 Token 用量。仓库内的 Runtime 已接入 Playground，每次管理一个任务。SDK 打包仍在规划中。

## 快速开始

需要 Corepack，以及符合应用要求的 Node.js 版本 `^22.22.2 || ^24.15.0 || >=26.0.0`。工作区固定使用 pnpm `10.34.9`。

在仓库根目录执行：

```bash
corepack enable
pnpm install --frozen-lockfile
```

启动服务前，创建 `apps/server/.env`：

```dotenv
DEEPSEEK_API_KEY=your_deepseek_api_key
```

使用有权访问 `deepseek-flash` 的 DeepSeek API Key。密钥只在服务端使用，切勿提交到 Git。真实模型请求可能产生费用。

在仓库根目录启动 Express 服务。服务监听 `http://127.0.0.1:3000`。

```bash
pnpm dev:server
```

在另一个终端中，从仓库根目录启动 Playground：

```bash
pnpm dev:web
```

打开 Vite 输出的地址，通常为 `http://localhost:5173`。开发期间，Vite 将 `/api` 请求转发给 Express。

在 Playground 中发送 Prompt 即可观察回复逐步显示。停止生成会保留已收到的文本，并允许再次发送。

## API

| 接口                    | 行为                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `GET /api/health`       | 服务运行时返回 HTTP 200。此检查不访问 DeepSeek。                                              |
| `POST /api/chat/stream` | 接收对话消息数组，如 `{"messages":[{"role":"user","content":"..."}]}` ，以 SSE 事件传输回复。 |

直接请求 Express 的流式接口：

```bash
curl -N --fail-with-body http://127.0.0.1:3000/api/chat/stream \
  -H 'Content-Type: application/json' \
  --data '{"messages":[{"role":"user","content":"Count from one to five."}]}'
```

成功的流式响应会先发送一个或多个 `delta` 事件，最后发送一个 `done` 事件。事件载荷、错误码、取消和超时行为见[流式协议文档（英文）](./docs/streaming-protocol.md)。

## 仓库结构

| 路径              | 职责                                          |
| ----------------- | --------------------------------------------- |
| `apps/server`     | Express API、DeepSeek 集成和后端测试。        |
| `apps/playground` | 基于 Vue 3、Vite 和 Element Plus 的开发界面。 |
| `docs`            | 流式协议、客户端传输和 Runtime 文档。         |

DeepSeek 将响应流发送给 Express，Express 通过 Vite 开发代理向浏览器转发 SSE。在 `apps/playground/src/streaming` 中，`stream-chat.ts` 负责请求和字节解码，`sse-parser.ts` 组装事件帧，`chat-events.ts` 校验载荷。`chat-transport.ts` 管理请求和流的终止。

`apps/playground/src/runtime` 中的框架无关 Runtime 消费经类型校验的传输事件并发布状态快照，由 `App.vue` 渲染。详见[客户端传输文档（英文）](./docs/streaming-transport.md)和 [Runtime Core 文档（英文）](./docs/runtime-core.md)。

## 开发与测试

在仓库根目录执行：

```bash
pnpm check        # Lint、格式检查、类型检查和测试
pnpm test         # 运行自动化测试套件
pnpm test:server  # 运行服务端测试
```

自动化测试覆盖 SSE 编码与解析、流式 API、客户端传输生命周期，以及 Runtime 的状态、订阅和请求隔离。HTTP 集成测试使用本地模拟上游，需要绑定本机临时端口的权限，无需真实 DeepSeek API Key。

## 后续计划

- **下一步。** 在单任务 Runtime 的基础上实现会话与请求管理。
- **性能。** 为高频增量输出批量更新并调度界面渲染。
- **可观测性。** 采集首字节时间（TTFB）、首 Token 时间（TTFT）及请求生命周期指标，并通过追踪定位延迟和异常。

## 许可证

[MIT](./LICENSE)。

import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';

export interface MockUpstream {
  baseURL: string;
  close(): Promise<void>;
}

export async function startMockUpstream(handler: RequestListener): Promise<MockUpstream> {
  const server = createServer(handler);

  const listening = once(server, 'listening');

  server.listen(0, '127.0.0.1');

  await listening;

  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    closing ??= new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      // 在关闭活动中的 HTTP 请求之前，请停止接受连接。
      server.closeAllConnections();
    });
    return closing;
  }

  const address = server.address();
  if (!address || typeof address === 'string') {
    await close();
    throw new Error('Mock upstream did not bind to a TCP port.');
  }

  return { baseURL: `http://127.0.0.1:${address.port}`, close };
}

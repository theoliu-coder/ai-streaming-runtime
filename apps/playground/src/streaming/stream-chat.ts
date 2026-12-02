/** 按接收顺序交付解码后的原始 SSE 文本片段。 */
export async function* streamChat(
  prompt: string,
  signal?: AbortSignal,
): AsyncGenerator<string, void, void> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
    signal,
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`The streaming request failed (HTTP ${response.status}).`);
  }

  if (!response.body) {
    throw new Error('The streaming response has no body.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let reachedEOF = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        reachedEOF = true;
        const tail = decoder.decode();
        if (tail.length > 0) yield tail;
        return;
      }

      // 保留不完整的 UTF-8 字节序列，等待下一次读取补齐。
      const text = decoder.decode(value, { stream: true });
      if (text.length > 0) yield text;
    }
  } finally {
    try {
      if (!reachedEOF) {
        // 保留原本的读取错误，避免被清理失败覆盖。
        await reader.cancel().catch(() => {});
      }
    } finally {
      reader.releaseLock();
    }
  }
}

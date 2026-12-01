import { expect, test } from 'vitest';

import { startMockUpstream } from './mock-upstream.js';

test('returns a configured HTTP 429 JSON response', async () => {
  const body = { error: { message: 'Rate limit exceeded.' } };
  const upstream = await startMockUpstream((_request, response) => {
    response.writeHead(429, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });

  try {
    const response = await fetch(upstream.baseURL, { signal: AbortSignal.timeout(2_000) });

    expect(response.status).toBe(429);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual(body);
  } finally {
    await upstream.close();
  }
});

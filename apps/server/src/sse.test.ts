import { describe, expect, test } from 'vitest';

import { encodeSSE } from './sse.js';
import type { ChatStreamEvent } from './sse.js';

describe('encodeSSE', () => {
  describe('delta events', () => {
    test.each([
      {
        name: 'encodes a delta event',
        text: 'Hello',
        expected: 'event: delta\ndata: {"text":"Hello"}\n\n',
      },
      {
        name: 'encodes an empty text delta',
        text: '',
        expected: 'event: delta\ndata: {"text":""}\n\n',
      },
      {
        name: 'encodes a single-character delta',
        text: 'A',
        expected: 'event: delta\ndata: {"text":"A"}\n\n',
      },
      {
        name: 'preserves whitespace-only text',
        text: '   ',
        expected: 'event: delta\ndata: {"text":"   "}\n\n',
      },
      {
        name: 'preserves leading and trailing spaces',
        text: ' Hello ',
        expected: 'event: delta\ndata: {"text":" Hello "}\n\n',
      },
      {
        name: 'escapes newline characters',
        text: 'Hello\nworld',
        expected: 'event: delta\ndata: {"text":"Hello\\nworld"}\n\n',
      },
      {
        name: 'escapes double quotes',
        text: 'Say "Hello"',
        expected: 'event: delta\ndata: {"text":"Say \\"Hello\\""}\n\n',
      },
      {
        name: 'escapes backslashes',
        text: 'C:\\temp',
        expected: 'event: delta\ndata: {"text":"C:\\\\temp"}\n\n',
      },
      {
        name: 'preserves Chinese characters',
        text: '你好',
        expected: 'event: delta\ndata: {"text":"你好"}\n\n',
      },
      {
        name: 'preserves emoji characters',
        text: '🙂',
        expected: 'event: delta\ndata: {"text":"🙂"}\n\n',
      },
    ])('$name', ({ text, expected }) => {
      const message: ChatStreamEvent = {
        event: 'delta',
        data: { text },
      };

      const actual = encodeSSE(message);

      expect(actual).toBe(expected);
    });
  });

  describe('done events', () => {
    test.each([
      {
        name: 'preserves reported token counts',
        usage: { promptTokens: 4, completionTokens: 6, totalTokens: 10 },
        expected:
          'event: done\ndata: {"finishReason":"stop","model":"mock-model","usage":{"promptTokens":4,"completionTokens":6,"totalTokens":10}}\n\n',
      },
      {
        name: 'preserves null token counts',
        usage: { promptTokens: null, completionTokens: null, totalTokens: null },
        expected:
          'event: done\ndata: {"finishReason":"stop","model":"mock-model","usage":{"promptTokens":null,"completionTokens":null,"totalTokens":null}}\n\n',
      },
      {
        name: 'preserves zero token counts',
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        expected:
          'event: done\ndata: {"finishReason":"stop","model":"mock-model","usage":{"promptTokens":0,"completionTokens":0,"totalTokens":0}}\n\n',
      },
    ])('$name', ({ usage, expected }) => {
      const message: ChatStreamEvent = {
        event: 'done',
        data: { finishReason: 'stop', model: 'mock-model', usage },
      };

      const actual = encodeSSE(message);

      expect(actual).toBe(expected);
    });
  });

  describe('error events', () => {
    test.each([
      {
        name: 'preserves the error code and message',
        error: { code: 'UPSTREAM_ERROR', message: 'The upstream model request failed.' },
        expected:
          'event: error\ndata: {"error":{"code":"UPSTREAM_ERROR","message":"The upstream model request failed."}}\n\n',
      },
      {
        name: 'escapes newline characters in the error message',
        error: { code: 'UPSTREAM_ERROR', message: 'The request failed.\nPlease try again.' },
        expected:
          'event: error\ndata: {"error":{"code":"UPSTREAM_ERROR","message":"The request failed.\\nPlease try again."}}\n\n',
      },
    ])('$name', ({ error, expected }) => {
      const message: ChatStreamEvent = {
        event: 'error',
        data: { error },
      };

      const actual = encodeSSE(message);

      expect(actual).toBe(expected);
    });
  });
});

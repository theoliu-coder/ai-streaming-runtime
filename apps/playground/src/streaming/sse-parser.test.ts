import { expect, test } from 'vitest';

import { SSEParser } from './sse-parser.js';

test.each(['\n', '\r\n', '\r'])('parses events across chunk boundaries with %j endings', (eol) => {
  const input = ['event: delta', 'data:  你好🙂 ', 'data: a:b', '', 'data', '', ''].join(eol);
  const expected = [
    { event: 'delta', data: ' 你好🙂 \na:b', id: '' },
    { event: 'message', data: '', id: '' },
  ];

  expect(new SSEParser().push(input)).toEqual(expected);

  const parser = new SSEParser();
  expect(input.split('').flatMap((char) => parser.push(char))).toEqual(expected);
});

test('dispatches only after an empty line, even with a split CRLF', () => {
  const parser = new SSEParser();
  expect(parser.push('data: one\r')).toEqual([]);
  expect(parser.push('')).toEqual([]);
  expect(parser.push('\ndata: two\r')).toEqual([]);
  expect(parser.push('\n\r')).toEqual([{ event: 'message', data: 'one\ntwo', id: '' }]);
  expect(parser.push('\n')).toEqual([]);
});

test('ignores comments and unknown fields, and resets event type without data', () => {
  const parser = new SSEParser();
  expect(parser.push(':comment\nunknown: skip\nretry: 2000\nevent: stale\n\n')).toEqual([]);
  expect(parser.push('data:\t ab : c \n\n')).toEqual([
    { event: 'message', data: '\t ab : c ', id: '' },
  ]);
});

test('inherits IDs, ignores IDs with NUL, and resets the ID on an empty value', () => {
  const parser = new SSEParser();
  expect(
    parser.push('id: 7\n\ndata: one\n\nid: bad\0id\ndata: two\n\nid\ndata: three\n\n'),
  ).toEqual([
    { event: 'message', data: 'one', id: '7' },
    { event: 'message', data: 'two', id: '7' },
    { event: 'message', data: 'three', id: '' },
  ]);
});

test.each(['data: unfinished', 'data: unfinished\n'])(
  'discards incomplete EOF input %j and closes the parser',
  (input) => {
    const parser = new SSEParser();
    expect(parser.push(input)).toEqual([]);
    expect(parser.finish()).toBeUndefined();
    expect(parser.finish()).toBeUndefined();
    expect(() => parser.push('\n\n')).toThrow('already finished');
  },
);

test('isolates pending data, event type and ID between instances', () => {
  const first = new SSEParser();
  const second = new SSEParser();
  expect(first.push('id: 1\nevent: delta\ndata: fir')).toEqual([]);
  expect(second.push('data: second\n\n')).toEqual([{ event: 'message', data: 'second', id: '' }]);
  expect(first.push('st\n\n')).toEqual([{ event: 'delta', data: 'first', id: '1' }]);
});

export interface SSEEvent {
  event: string;
  data: string;
  id: string;
}

/** 增量解析单条流中已解码的 SSE 文本。 */
export class SSEParser {
  private lineParts: string[] = [];
  private dataLines: string[] = [];
  private eventType = '';
  private lastEventId = '';
  private skipLF = false;
  private finished = false;

  push(chunk: string): SSEEvent[] {
    if (this.finished) throw new Error('The SSE parser has already finished.');

    const events: SSEEvent[] = [];
    let start = 0;

    for (let index = 0; index < chunk.length; index++) {
      const char = chunk[index];
      if (this.skipLF) {
        this.skipLF = false;
        if (char === '\n') {
          start = index + 1;
          continue;
        }
      }
      if (char !== '\n' && char !== '\r') continue;

      this.lineParts.push(chunk.slice(start, index));
      this.processLine(this.lineParts.join(''), events);
      this.lineParts = [];
      start = index + 1;
      // CR 立即结束当前行，紧随其后的 LF 属于同一个换行符。
      this.skipLF = char === '\r';
    }

    if (start < chunk.length) this.lineParts.push(chunk.slice(start));
    return events;
  }

  /** 丢弃未完成的输入。可重复调用，结束后再调用 push 会抛错。 */
  finish(): void {
    this.finished = true;
    this.lineParts = [];
    this.dataLines = [];
    this.eventType = '';
    this.lastEventId = '';
    this.skipLF = false;
  }

  private processLine(line: string, events: SSEEvent[]): void {
    if (line === '') {
      // 空 data 字段也会产生事件，只有缺少 data 字段时才跳过。
      if (this.dataLines.length > 0) {
        events.push({
          event: this.eventType || 'message',
          data: this.dataLines.join('\n'),
          id: this.lastEventId,
        });
      }
      this.dataLines = [];
      this.eventType = '';
      return;
    }

    const colon = line.indexOf(':');
    if (colon === 0) return;

    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    switch (field) {
      case 'event':
        this.eventType = value;
        break;
      case 'data':
        this.dataLines.push(value);
        break;
      case 'id':
        if (!value.includes('\0')) this.lastEventId = value;
        break;
    }
  }
}

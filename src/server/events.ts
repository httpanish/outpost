import type { ServerEvent } from '../shared/types.ts';

const KEEP_ALIVE_MS = 20_000;
/** A tab this many events behind is not reading. It reloads its chat when it reconnects. */
const MAX_BACKLOG = 5_000;

/** Sends every event to every open tab. */
export class EventHub {
  private tabs = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private encoder = new TextEncoder();
  private timer = setInterval(() => this.write(': keep-alive\n\n'), KEEP_ALIVE_MS).unref();

  connect(): Response {
    let tab: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        tab = controller;
        this.tabs.add(tab);
        tab.enqueue(this.encoder.encode('retry: 1000\n\n'));
      },
      cancel: () => void this.tabs.delete(tab),
    });
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
    });
  }

  send(event: ServerEvent): void {
    this.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  close(): void {
    clearInterval(this.timer);
    for (const tab of this.tabs) tab.close();
    this.tabs.clear();
  }

  private write(text: string): void {
    const bytes = this.encoder.encode(text);
    for (const tab of this.tabs) {
      if ((tab.desiredSize ?? 0) < -MAX_BACKLOG) {
        this.tabs.delete(tab);
        tab.close();
      } else {
        tab.enqueue(bytes);
      }
    }
  }
}

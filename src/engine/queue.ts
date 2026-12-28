/** An async list: push from one side, `for await` from the other. */
export class Queue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private closed = false;
  private wake = () => {};

  push(item: T): void {
    this.items.push(item);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.closed) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

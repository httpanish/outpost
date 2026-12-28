import type { Engine, EngineEvent, Turn } from '../src/engine/index.ts';
import { Queue } from '../src/engine/queue.ts';

/** An engine whose replies are driven by the test. */
export class FakeEngine implements Engine {
  turns: Turn[] = [];
  deleted: string[] = [];
  private live = new Map<string, Queue<EngineEvent>>();

  send(turn: Turn) {
    this.turns.push(turn);
    const events = new Queue<EngineEvent>();
    this.live.set(turn.chatId, events);
    events.push({ type: 'session', sessionId: turn.sessionId ?? `session-${this.turns.length}` });
    events.push({ type: 'part', part: { id: 'p1', type: 'text', text: '' } });
    return events;
  }
  private at(index: number) {
    return this.live.get(this.turns.at(index)!.chatId)!;
  }
  say(text: string, turn = -1) {
    this.at(turn).push({ type: 'text', partId: 'p1', text });
  }
  /** Shows a tool call, or updates one already shown. */
  step(id: string, label: string, state: 'running' | 'done' | 'failed', detail?: string, turn = -1) {
    this.at(turn).push({ type: 'part', part: { id, type: 'activity', label, state, ...(detail ? { detail } : {}) } });
  }
  /** Takes a part back, as when Claude Code replaces a message. */
  remove(partId: string, turn = -1) {
    this.at(turn).push({ type: 'remove', partId });
  }
  /** Adds a new piece of text after everything shown so far. */
  sayNext(id: string, text: string, turn = -1) {
    this.at(turn).push({ type: 'part', part: { id, type: 'text', text } });
  }
  replaceSession(sessionId: string, turn = -1) {
    this.at(turn).push({ type: 'session', sessionId });
  }
  finish(turn = -1, end: Omit<Extract<EngineEvent, { type: 'end' }>, 'type'> = { outcome: 'complete' }) {
    const events = this.at(turn);
    this.live.delete(this.turns.at(turn)!.chatId);
    events.push({ type: 'end', ...end });
    events.close();
  }
  async stop(chatId: string) {
    const events = this.live.get(chatId);
    this.live.delete(chatId);
    events?.push({ type: 'end', outcome: 'stopped' });
    events?.close();
  }
  close = (chatId: string) => this.stop(chatId);
  deleteFails = false;
  async deleteSession(sessionId: string) {
    if (this.deleteFails) throw new Error('disk problem');
    this.deleted.push(sessionId);
  }
  async status() {
    return { installed: true, version: '2.1.358', versionTested: true, signedIn: true, plan: 'pro' };
  }
  async models() { return [{ id: 'sonnet', name: 'Sonnet 5.6' }, { id: 'haiku', name: 'Haiku 5.5' }]; }
  async shutdown() { for (const id of [...this.live.keys()]) await this.stop(id); }
}

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { RETRY_PART, type EngineError, type Paper, type Part, type PartChange } from '../shared/types.ts';
import { engineError } from './errors.ts';
import { PAPER_TOOLS, toolId, type NotesOnPaper, type ShownTool } from './paper-tools.ts';

export type Outcome = 'complete' | 'stopped' | 'failed';
export type EngineEvent =
  | { type: 'session'; sessionId: string }
  | PartChange
  | { type: 'end'; outcome: Outcome; error?: EngineError };

/** About 20 seconds. Left alone, Claude Code retries for three minutes. */
const OFFLINE_ATTEMPTS = 6;
/** What to show for each tool. */
const TOOLS = new Map<string, ShownTool>([
  ['WebSearch', { label: 'Searching the web', detail: ({ query }) => (typeof query === 'string' ? query : undefined) }],
  ...Object.entries(PAPER_TOOLS).map(([name, shown]) => [toolId(name), shown] as const),
]);
type Activity = Extract<Part, { type: 'activity' }>;

/** Turns the SDK's messages for one reply into engine events. */
export class Translator {
  /** Claude Code accepted the session. A failure before this can be retried safely. */
  started = false;
  /** Set when the SDK would otherwise keep waiting: minutes when offline, hours for a plan limit. */
  gaveUpWaiting = false;

  private messageId = '';
  /** Text parts still streaming, by Claude message, oldest first. */
  private openText = new Map<string, string[]>();
  /** Which part each SDK message produced, for when Claude Code replaces one. */
  private partsByMessage = new Map<string, string>();
  /** Tool calls in progress. `finished` describes one again, because its result can say more. */
  private running = new Map<string, { part: Activity; finished: () => Activity }>();
  private newParts = 0;
  private retrying = false;
  private unreachable = false;
  private resetsAt: number | undefined;
  private failure: string | undefined;

  constructor(
    private emit: (event: EngineEvent) => void,
    private papers: () => Paper[],
    private notes: () => NotesOnPaper[] = () => [],
  ) {}

  /** Returns true when the reply is over. */
  handle(message: SDKMessage, stopRequested: boolean): boolean {
    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') {
          this.started = true;
          this.emit({ type: 'session', sessionId: message.session_id });
        } else if (message.subtype === 'api_retry') {
          if (message.usage_limit) {
            this.failure = 'rate_limit';
            this.resetsAt = message.usage_limit.resets_at * 1000;
            this.gaveUpWaiting = true;
            this.end(stopRequested ? 'stopped' : 'failed');
            return true;
          }
          this.unreachable = message.error_status === null;
          if (this.unreachable && message.attempt >= OFFLINE_ATTEMPTS) {
            this.gaveUpWaiting = true;
            this.end(stopRequested ? 'stopped' : 'failed');
            return true;
          }
          this.showRetrying();
        }
        return false;
      case 'stream_event':
        if (message.parent_tool_use_id === null) this.stream(message.event);
        return false;
      case 'assistant':
        if (message.parent_tool_use_id === null) this.assistant(message);
        return false;
      case 'user':
        this.toolResults(message.message.content);
        return false;
      case 'rate_limit_event':
        if (message.rate_limit_info.status === 'rejected') {
          this.failure ??= 'rate_limit';
          if (message.rate_limit_info.resetsAt) this.resetsAt = message.rate_limit_info.resetsAt * 1000;
        }
        return false;
      case 'result':
        // `subtype` misleads: signed out is "success", and a stopped reply is an error.
        if (stopRequested || message.terminal_reason?.startsWith('aborted')) this.end('stopped');
        else this.end(message.is_error ? 'failed' : 'complete');
        return true;
      default:
        return false;
    }
  }

  end(outcome: Outcome): void {
    this.clearRetrying();
    for (const { part } of this.running.values()) {
      this.emit({ type: 'part', part: { ...part, state: outcome === 'complete' ? 'done' : 'failed' } });
    }
    this.running.clear();
    this.emit(outcome === 'failed' ? { type: 'end', outcome, error: this.error() } : { type: 'end', outcome });
  }

  private error(): EngineError {
    switch (this.failure) {
      case 'authentication_failed':
        return engineError('signed_out');
      case 'rate_limit':
        return engineError('plan_limit', this.resetsAt);
      case 'model_not_found':
        return engineError('model_unavailable');
      default:
        return engineError(this.unreachable ? 'offline' : 'unknown');
    }
  }

  private stream(event: Extract<SDKMessage, { type: 'stream_event' }>['event']): void {
    this.unreachable = false;
    this.clearRetrying();
    if (event.type === 'message_start') {
      this.messageId = event.message.id;
    } else if (event.type === 'content_block_start') {
      if (event.content_block.type === 'text') {
        const id = this.addText(event.content_block.text);
        this.openText.set(this.messageId, [...(this.openText.get(this.messageId) ?? []), id]);
      } else if (event.content_block.type === 'tool_use') {
        this.useTool(event.content_block.id, event.content_block.name);
      }
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const partId = this.openText.get(this.messageId)?.at(-1);
      if (partId) this.emit({ type: 'text', partId, text: event.delta.text });
    }
  }

  private assistant(message: Extract<SDKMessage, { type: 'assistant' }>): void {
    for (const uuid of message.supersedes ?? []) {
      const partId = this.partsByMessage.get(uuid);
      if (!partId) continue;
      this.running.delete(partId);
      this.emit({ type: 'remove', partId });
    }
    // An error message holds raw detail for logs, not a reply for the reader.
    if (message.error) {
      this.failure = message.error;
      return;
    }
    for (const block of message.message.content) {
      if (block.type === 'text') {
        const streamed = this.openText.get(message.message.id)?.shift();
        if (streamed) this.emit({ type: 'part', part: { id: streamed, type: 'text', text: block.text } });
        this.partsByMessage.set(message.uuid, streamed ?? this.addText(block.text));
      } else if (block.type === 'tool_use') {
        this.useTool(block.id, block.name, block.input as Record<string, unknown>);
        this.partsByMessage.set(message.uuid, block.id);
      }
    }
  }

  private toolResults(content: unknown): void {
    if (!Array.isArray(content)) return;
    for (const block of content as { type?: string; tool_use_id?: string; is_error?: boolean }[]) {
      const activity = block.type === 'tool_result' && block.tool_use_id && this.running.get(block.tool_use_id);
      if (!activity) continue;
      this.running.delete(activity.part.id);
      this.emit({ type: 'part', part: { ...activity.finished(), state: block.is_error ? 'failed' : 'done' } });
    }
  }

  private addText(text: string): string {
    const id = `text-${++this.newParts}`;
    this.emit({ type: 'part', part: { id, type: 'text', text } });
    return id;
  }

  /** Called twice for a streamed tool call: first without its input. */
  private useTool(id: string, name: string, input?: Record<string, unknown>): void {
    const tool = TOOLS.get(name);
    if (!tool) return;
    const describe = (): Activity => {
      const detail = input && tool.detail(input, this.papers(), this.notes());
      return { id, type: 'activity', label: tool.label, state: 'running', ...(detail ? { detail } : {}) };
    };
    const part = describe();
    this.running.set(id, { part, finished: describe });
    this.emit({ type: 'part', part });
  }

  private showRetrying(): void {
    if (this.retrying) return;
    this.retrying = true;
    this.emit({
      type: 'part',
      part: { id: RETRY_PART, type: 'activity', label: 'Connection problem, retrying', state: 'running' },
    });
  }

  private clearRetrying(): void {
    if (!this.retrying) return;
    this.retrying = false;
    this.emit({ type: 'remove', partId: RETRY_PART });
  }
}

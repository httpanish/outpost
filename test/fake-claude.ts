// Stands in for the SDK's `query`, using message shapes recorded from real sessions.
import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

type Raw = Record<string, unknown>;
export interface Session {
  options: Options;
  prompts: string[];
  models: string[];
  closed: boolean;
}
/** Yields the messages for one user message. `stopped` resolves on interrupt. */
export type Script = (turn: {
  text: string;
  session: Session;
  stopped: Promise<void>;
}) => AsyncIterable<Raw>;

export const init = (session_id = 's1'): Raw => ({ type: 'system', subtype: 'init', session_id });
export const ok: Raw = { type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed' };
export const aborted: Raw = {
  type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming',
};
const stream = (event: Raw): Raw => ({ type: 'stream_event', parent_tool_use_id: null, event });
export const start = (id: string) => stream({ type: 'message_start', message: { id } });
export const block = (index: number, content_block: Raw) =>
  stream({ type: 'content_block_start', index, content_block });
export const delta = (index: number, text: string) =>
  stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
export const assistant = (id: string, content: Raw[], extra: Raw = {}): Raw => ({
  type: 'assistant', uuid: `u-${id}`, parent_tool_use_id: null, message: { id, content }, ...extra,
});

export async function* reply(text: string, id = 'm1'): AsyncGenerator<Raw> {
  yield start(id);
  yield block(0, { type: 'text', text: '' });
  for (const piece of text.match(/.{1,4}/gs) ?? []) yield delta(0, piece);
  yield assistant(id, [{ type: 'text', text }]);
}

export function fakeClaude(script: Script) {
  const sessions: Session[] = [];
  const query = ({ prompt, options }: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => {
    const session: Session = { options: options!, prompts: [], models: [options!.model!], closed: false };
    sessions.push(session);
    let stop = () => {};
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    async function* run() {
      const input = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
      for (;;) {
        const next = await Promise.race([input.next(), ended.then(() => null)]);
        if (!next || next.done) return;
        const text = next.value.message.content as string;
        session.prompts.push(text);
        const stopped = new Promise<void>((resolve) => (stop = resolve));
        const turn = script({ text, session, stopped })[Symbol.asyncIterator]();
        for (;;) {
          const message = await Promise.race([turn.next(), ended.then(() => null)]);
          if (!message) return;
          if (message.done) break;
          yield message.value;
        }
      }
    }
    return Object.assign(run(), {
      interrupt: async () => void stop(),
      setModel: async (model: string) => void session.models.push(model),
      supportedModels: async () => [
        { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default' },
        { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' },
        { value: 'claude-opus-5', resolvedModel: 'claude-opus-5', displayName: 'Opus 5' },
      ],
      close: () => { session.closed = true; end(); },
    }) as unknown as Query;
  };
  return { query, sessions };
}

import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { messageText, type Bot, type Message } from '../shared/types.ts';
import { Character } from './character.tsx';
import { errorText } from './format.ts';

const PLUGINS = [remarkGfm];
const COMPONENTS: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  // Loading a remote image would let a reply contact another site.
  img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noopener noreferrer">{alt || 'Image'}</a>,
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
};

const Text = memo(({ text }: { text: string }) => (
  <Markdown remarkPlugins={PLUGINS} components={COMPONENTS}>{text}</Markdown>
));

const NOTES: Partial<Record<Message['status'], string>> = {
  stopped: 'Stopped.',
  interrupted: 'Outpost closed before this reply finished.',
  failed: 'The reply failed.',
};

export const UserMessage = memo(({ message }: { message: Message }) => (
  <li className="from-user"><div className="bubble">{messageText(message.parts)}</div></li>
));

export const BotMessage = memo(({ message, name, shape, colour }: { message: Message } & Pick<Bot, 'name' | 'shape' | 'colour'>) => {
  const streaming = message.status === 'streaming';
  const parts = message.parts.filter((part) => part.type !== 'text' || part.text);
  const note = message.error ? errorText(message.error) : NOTES[message.status];
  const waiting = streaming && !parts.some((part) => part.type === 'text' || part.state === 'running');
  return (
    <li className="from-bot">
      <Character shape={shape} colour={colour} size="small" />
      <div className="bot-message">
        <span className={`speaker colour-${colour}`}>{name}</span>
        {parts.map((part) =>
          part.type === 'text' ? (
            <div key={part.id} className="bubble markdown"><Text text={part.text} /></div>
          ) : (
            <p key={part.id} className={`activity ${streaming ? part.state : 'done'}`}>
              {part.label}{part.detail && `: ${part.detail}`}{part.state === 'failed' && !streaming && ' (not finished)'}
            </p>
          ),
        )}
        {waiting && <p className="activity running">Thinking</p>}
        {note && <p className={`note ${message.status}`}><WithCode text={note} /></p>}
      </div>
    </li>
  );
});

/** Shows `commands` in plain text as code. */
export function WithCode({ text }: { text: string }) {
  return text.split('`').map((piece, index) => (index % 2 ? <code key={index}>{piece}</code> : piece));
}

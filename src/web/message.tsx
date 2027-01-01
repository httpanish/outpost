import { Fragment, memo, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath, { type Options as MathOptions } from 'remark-math';
import { authorList, messageText, paperId, RETRY_PART, type Bot, type ErrorCode, type Message, type PaperCard, type Part } from '../shared/types.ts';
import { Character } from './character.tsx';
import { Equation } from './equation.tsx';
import { errorText } from './format.ts';
import { navigate, readerPath } from './route.ts';
import { Spinner, Steps, type Step } from './steps.tsx';
import { isWarning, StatusBadge } from './status-badge.tsx';
import { store, usePaperStatus } from './store.ts';

// Single dollar signs stay as text, because they are usually prices.
const MATH: MathOptions = { singleDollarTextMath: false };
const REMARK: React.ComponentProps<typeof Markdown>['remarkPlugins'] = [remarkGfm, [remarkMath, MATH]];
const COMPONENTS: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  // Loading a remote image would let a reply contact another site.
  img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noopener noreferrer">{alt || 'Image'}</a>,
  // Equations arrive as code with a special class name.
  code: ({ className, children }) => {
    if (!className?.includes('language-math')) return <code className={className}>{children}</code>;
    return <Equation tex={String(children).trim()} display={className.includes('math-display')} />;
  },
  pre: ({ node, children }) => {
    const [code] = node?.children ?? [];
    const isEquation = code?.type === 'element' && String(code.properties.className).includes('language-math');
    return isEquation ? <div>{children}</div> : <pre>{children}</pre>;
  },
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
};

export const Text = memo(({ text }: { text: string }) => (
  <Markdown remarkPlugins={REMARK} components={COMPONENTS}>{text}</Markdown>
));

const NOTES: Partial<Record<Message['status'], string>> = {
  stopped: 'Stopped.',
  interrupted: 'Outpost closed before this reply finished.',
  failed: 'The reply failed.',
};
const FIXED_IN_SETTINGS: ErrorCode[] = ['not_installed', 'signed_out'];

export const UserMessage = memo(({ message, botId }: { message: Message; botId: string }) => {
  const text = messageText(message.parts);
  return (
    <li className="from-user">
      {text && <div className="bubble">{text}</div>}
      {message.parts.map((part) => part.type === 'paper' && <Paper key={part.id} paper={part.paper} botId={botId} />)}
    </li>
  );
});

function Paper({ paper, botId }: { paper: PaperCard; botId: string }) {
  const { title, authors } = paper;
  const status = usePaperStatus(paper.arxivId);
  return (
    <article className="paper" aria-label={title}>
      <header>
        <span className="paper-kind"><span className="hint">Paper</span>{status && <StatusBadge notice={status.notice} />}</span>
        <a href={`https://arxiv.org/abs/${paperId(paper)}`} target="_blank" rel="noopener noreferrer">arXiv {paperId(paper)} ↗</a>
      </header>
      <h3>{title}</h3>
      <p className="hint">{authorList(authors)}</p>
      {status && isWarning(status.notice) && (
        <p className="hint">
          This may refer to the published version. Check the details before relying on it.{' '}
          {status.detailsUrl && <a href={status.detailsUrl} target="_blank" rel="noopener noreferrer">Details</a>}
        </p>
      )}
      {paper.abstractOnly && <p className="hint">Only the abstract can be read. arXiv has no readable web version.</p>}
      <p className="paper-actions">
        <button type="button" onClick={() => navigate(readerPath(botId, paperId(paper)))}>Read</button>
      </p>
    </article>
  );
}

type TextPart = Extract<Part, { type: 'text' }>;
type PaperPart = Extract<Part, { type: 'paper' }>;
type Block = TextPart | { id: string; type: 'work'; steps: Step[]; papers: PaperPart[] };

/** Groups the steps between two pieces of text. Papers found on the way go below, so they don't split the group. */
function toBlocks(parts: Part[]): Block[] {
  const blocks: Block[] = [];
  for (const part of parts) {
    if (part.type === 'text') {
      blocks.push(part);
      continue;
    }
    let work = blocks.at(-1);
    if (work?.type !== 'work') {
      // Numbered, because Claude Code can replace the group's first part while its card is open.
      const groups = blocks.filter((block) => block.type === 'work').length;
      work = { id: `work-${groups}`, type: 'work', steps: [], papers: [] };
      blocks.push(work);
    }
    if (part.type === 'activity') work.steps.push(part);
    else work.papers.push(part);
  }
  return blocks;
}

export const BotMessage = memo(({ message, botId, name, shape, colour, canRetry, onToggleSteps }: {
  message: Message;
  botId: string;
  onToggleSteps: () => void;
  /** Only the latest reply can be tried again. */
  canRetry: boolean;
} & Pick<Bot, 'name' | 'shape' | 'colour'>) => {
  const streaming = message.status === 'streaming';
  const retrying = streaming && message.parts.some((part) => part.id === RETRY_PART);
  const parts = message.parts.filter((part) => part.id !== RETRY_PART && (part.type !== 'text' || part.text));
  const blocks = toBlocks(parts);
  const working = parts.some((part) => part.type === 'activity' && part.state === 'running');
  const waiting = streaming && !retrying && !working && blocks.at(-1)?.type !== 'text';
  return (
    <li className="from-bot">
      <Character shape={shape} colour={colour} size="small" />
      <div className="bot-message">
        <span className={`speaker colour-${colour}`}>{name}</span>
        {blocks.map((block, index) =>
          block.type === 'text' ? (
            <div key={block.id} className="bubble markdown"><Text text={block.text} /></div>
          ) : (
            <Fragment key={block.id}>
              {block.steps.length > 0 && (
                <Steps
                  steps={block.steps}
                  streaming={streaming}
                  current={message.status !== 'complete' && index === blocks.length - 1}
                  onToggle={onToggleSteps}
                />
              )}
              {block.papers.map((part) => <Paper key={part.id} paper={part.paper} botId={botId} />)}
            </Fragment>
          ),
        )}
        {retrying && <p className="thinking"><Spinner />Connection problem, retrying</p>}
        {waiting && <p className="thinking"><Spinner />Thinking</p>}
        <Ending message={message} botId={botId} canRetry={canRetry} />
      </div>
    </li>
  );
});

/** Says why a reply is incomplete, and offers the next step. */
function Ending({ message, botId, canRetry }: { message: Message; botId: string; canRetry: boolean }) {
  const [problem, setProblem] = useState('');
  const { status, error } = message;
  const note = error ? errorText(error) : NOTES[status];
  if (!note) return null;
  if (status === 'stopped') return <p className="note">{note}</p>;
  const settings = error && FIXED_IN_SETTINGS.includes(error.code);
  // The same link would only fail again.
  const retry = canRetry && error?.code !== 'paper_not_found';
  return (
    <div className={`ending ${status}`}>
      <p><WithCode text={note} /></p>
      {(settings || retry) && (
        <div className="ending-actions">
          {settings && <button type="button" onClick={() => navigate('/settings')}>Open Settings</button>}
          {retry && (
            <button type="button" onClick={() => {
              setProblem('');
              store.retry(botId, message.id).catch((failure: Error) => setProblem(failure.message));
            }}>Retry</button>
          )}
        </div>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  );
}

/** Shows `commands` in plain text as code. */
export function WithCode({ text }: { text: string }) {
  return text.split('`').map((piece, index) => (index % 2 ? <code key={index}>{piece}</code> : piece));
}

import { Fragment, type CSSProperties, type ReactNode } from 'react';
import {
  CELL_GAP, LINE_GAP, NOTE_OFFSET, runsText, runText,
  type FigureState, type Passage, type Run, type Target, type Targets,
} from '../shared/reader.ts';
import { Equation } from './equation.tsx';

/** Null for a mention that leads nowhere. IDs come from the paper, so one may be `constructor`. */
export const targetOf = (targets: Targets, id: string): Target | null => (Object.hasOwn(targets, id) ? targets[id]! : null);

/** A highlighted range of a passage's plain text. `noteId` is null for a note being written. */
export interface Mark { start: number; end: number; noteId: string | null }

interface Drawing {
  marks: Mark[];
  /** The note whose highlight flashes. */
  flash: string | null;
  /** Mentions with a target are buttons. The rest are plain text. */
  targets: Targets;
}

/**
 * Draws one passage. Every piece of text carries `data-at`, its offset in the passage's plain text, and
 * equations carry `data-atom`, their length, so a selection maps back to the exact characters.
 */
export function PassageView({ passage, index, marks, flash, targets, figures, figureUrl }: {
  passage: Passage;
  /** Null outside the paper's text, such as in a card. */
  index: number | null;
  figures: FigureState[];
  figureUrl: (index: number) => string;
} & Drawing) {
  const drawing = { marks, flash, targets };
  const at = index === null ? {} : { 'data-passage': index, id: `passage-${index}` };
  switch (passage.kind) {
    case 'heading': {
      const Heading = passage.depth <= 1 ? 'h2' : passage.depth === 2 ? 'h3' : 'h4';
      return <Heading {...at} className="passage">{piece(passage.title, 0, drawing)}</Heading>;
    }
    case 'paragraph':
      return <p {...at} className="passage">{runs(passage.runs, 0, drawing)}</p>;
    case 'equation':
      // The number has no `data-at`, so it is never part of a selection's text.
      return (
        <div {...at} className="passage equation">
          {atom(`$$${passage.tex}$$`.length, 0, drawing, <Equation tex={passage.tex} display />)}
          {passage.number && <span className="equation-number">{passage.number}</span>}
        </div>
      );
    case 'listing':
      return <pre {...at} className="passage">{piece(passage.code, 0, drawing)}</pre>;
    case 'table': {
      let offset = 0;
      return (
        <div {...at} className="passage table">
          <table><tbody>
            {passage.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => {
                  const start = offset;
                  offset += runsText(cell).length + (cellIndex < row.length - 1 ? CELL_GAP.length : LINE_GAP.length);
                  return <td key={cellIndex}>{runs(cell, start, drawing)}</td>;
                })}
              </tr>
            ))}
          </tbody></table>
        </div>
      );
    }
    case 'list': {
      let offset = 0;
      return (
        <ul {...at} className="passage">
          {passage.items.map((item, itemIndex) => {
            const start = offset;
            offset += runsText(item).length + LINE_GAP.length;
            return <li key={itemIndex}>{runs(item, start, drawing)}</li>;
          })}
        </ul>
      );
    }
    case 'figure': {
      const caption = runsText(passage.caption);
      return (
        <figure {...at} className="passage" style={{ '--pictures': passage.images.length } as CSSProperties}>
          {passage.images.map((image) => (
            <Figure key={image} state={figures[image] ?? 'missing'} url={figureUrl(image)} caption={caption} />
          ))}
          {passage.missing && <Figure state="missing" url="" caption={caption} />}
          {passage.caption.length > 0 && <figcaption>{runs(passage.caption, 0, drawing)}</figcaption>}
        </figure>
      );
    }
  }
}

function Figure({ state, url, caption }: { state: FigureState; url: string; caption: string }) {
  if (state === 'ready') return <img src={url} alt={caption || 'Figure'} />;
  return (
    <p className="figure-missing hint">
      {state === 'pending' ? 'Getting the figure from arXiv.' : 'Figure not available. See the original PDF.'}
    </p>
  );
}

/** Outside the paper's text there are no highlights, and every mention is plain text. */
const PLAIN: Drawing = { marks: [], flash: null, targets: {} };

export function Runs({ runs: list }: { runs: Run[] }) {
  return <>{runs(list, 0, PLAIN)}</>;
}

export function PlainPassage(props: { passage: Passage; figures: FigureState[]; figureUrl: (index: number) => string }) {
  return <PassageView {...props} {...PLAIN} index={null} />;
}

/** Neighbouring runs that lead to the same place are one mention, such as a name partly in italics. */
function runs(list: Run[], start: number, drawing: Drawing): ReactNode[] {
  const drawn: ReactNode[] = [];
  let offset = start;
  for (let from = 0, end; from < list.length; from = end) {
    const leads = mentionOf(list[from]!, drawing);
    for (end = from + 1; leads !== null && end < list.length && mentionOf(list[end]!, drawing) === leads;) end++;
    const pieces = plainRuns(list.slice(from, end), offset, drawing);
    drawn.push(leads === null ? <Fragment key={from}>{pieces}</Fragment> : <Mention key={from} to={leads}>{pieces}</Mention>);
    offset += runsText(list.slice(from, end)).length;
  }
  return drawn;
}

function mentionOf(run: Run, { targets }: Drawing): string | null {
  return 'text' in run && run.to !== undefined && targetOf(targets, run.to) ? run.to : null;
}

/** Not a `<button>`, whose text can't be selected by dragging or broken across lines. The reader opens it. */
function Mention({ to, children }: { to: string; children: ReactNode }) {
  return <span className="mention" role="button" tabIndex={0} aria-haspopup="dialog" data-mention={to}>{children}</span>;
}

function plainRuns(list: Run[], start: number, drawing: Drawing): ReactNode[] {
  let offset = start;
  return list.map((run, index) => {
    const at = offset;
    offset += runText(run).length;
    if ('text' in run) {
      const drawn = piece(run.text, at, drawing);
      return run.style === 'em' ? <em key={index}>{drawn}</em> : run.style === 'strong' ? <strong key={index}>{drawn}</strong> : <Fragment key={index}>{drawn}</Fragment>;
    }
    if ('tex' in run) return <Fragment key={index}>{atom(runText(run).length, at, drawing, <Equation tex={run.tex} display={run.display === true} />)}</Fragment>;
    const inside = runsText(run.note);
    return (
      <span key={index} className="footnote">
        {piece(' [Note: ', at, drawing)}
        {runs(run.note, at + NOTE_OFFSET, drawing)}
        {piece(']', at + NOTE_OFFSET + inside.length, drawing)}
      </span>
    );
  });
}

/** Text, split where highlights start and end. */
function piece(text: string, at: number, { marks, flash }: Drawing): ReactNode[] {
  const cuts = new Set([0, text.length]);
  for (const mark of marks) {
    for (const edge of [mark.start - at, mark.end - at]) if (edge > 0 && edge < text.length) cuts.add(edge);
  }
  const edges = [...cuts].sort((a, b) => a - b);
  return edges.slice(0, -1).map((from, index) => {
    const to = edges[index + 1]!;
    const covering = marks.filter((mark) => mark.start < at + to && mark.end > at + from);
    const segment = text.slice(from, to);
    if (!covering.length) return <span key={from} data-at={at + from}>{segment}</span>;
    return <mark key={from} data-at={at + from} {...markAttributes(covering, flash)}>{segment}</mark>;
  });
}

/** An equation, which is selected and highlighted whole. */
function atom(length: number, at: number, { marks, flash }: Drawing, drawn: ReactNode): ReactNode {
  const covering = marks.filter((mark) => mark.start < at + length && mark.end > at);
  const attributes = covering.length ? markAttributes(covering, flash) : {};
  return <span data-at={at} data-atom={length} {...attributes}>{drawn}</span>;
}

function markAttributes(covering: Mark[], flash: string | null) {
  const note = covering.find((mark) => mark.noteId !== null)?.noteId;
  const classes = ['highlight'];
  if (covering.some((mark) => mark.noteId === null)) classes.push('draft');
  if (flash && covering.some((mark) => mark.noteId === flash)) classes.push('flash');
  return { className: classes.join(' '), ...(note ? { 'data-note': note } : {}) };
}

export type Selected = { passage: number; start: number; end: number };

/** What the reader selected inside `root`, as plain-text offsets, or `across` if it spans passages. */
export function readSelection(root: HTMLElement): Selected | 'across' | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const first = passageOf(range.startContainer);
  if (!first || !root.contains(first)) return null;
  let [endNode, endOffset] = [range.endContainer, range.endOffset];
  if (passageOf(endNode) !== first) {
    // A triple-click selects a paragraph up to the start of whatever follows it.
    const beyond = document.createRange();
    beyond.setStartAfter(first);
    beyond.setEnd(endNode, endOffset);
    if (beyond.toString().trim()) return root.contains(endNode) ? 'across' : null;
    [endNode, endOffset] = [first.parentNode!, [...first.parentNode!.childNodes].indexOf(first) + 1];
  }
  const start = boundary(first, range.startContainer, range.startOffset, 'start');
  const end = boundary(first, endNode, endOffset, 'end');
  return end > start ? { passage: Number(first.dataset.passage), start, end } : null;
}

function passageOf(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>('[data-passage]') ?? null;
}

/** A point in the page, as an offset in the passage's plain text. A point inside an equation takes all of it. */
function boundary(passage: HTMLElement, node: Node, offset: number, side: 'start' | 'end'): number {
  let last = 0;
  for (const piece of passage.querySelectorAll<HTMLElement>('[data-at]')) {
    const at = Number(piece.dataset.at);
    const atom = piece.dataset.atom;
    const length = atom === undefined ? (piece.textContent ?? '').length : Number(atom);
    const contents = document.createRange();
    contents.selectNodeContents(piece);
    const where = contents.comparePoint(node, offset);
    if (where < 0) return at;
    if (where === 0) {
      if (atom !== undefined) return side === 'start' ? at : at + length;
      const before = document.createRange();
      before.setStart(piece, 0);
      before.setEnd(node, offset);
      return at + before.toString().length;
    }
    last = at + length;
  }
  return last;
}

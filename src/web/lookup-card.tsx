import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { runsText, type FigureState, type Passage, type ReaderPage, type Run } from '../shared/reader.ts';
import { ARXIV_NUMBER } from '../shared/types.ts';
import { PlainPassage, Runs, targetOf } from './passages.tsx';

/** The number needs one of these before it, because parts of other identifiers look the same. */
const CITED_ARXIV = new RegExp(
  String.raw`(?:arxiv(?:\.org\/(?:abs|html|pdf)\/|\s+preprint|\s*[:.])?\s*|(?<![\w/])abs\/|external links:(?:\s*\w+,)*\s*)(${ARXIV_NUMBER})(?!\d)`, 'i',
);

/** An open card: what it shows, the mention it was opened from, and where that was on the screen. */
export interface OpenLookup {
  name: string;
  /** One reference, or else the passages to show. */
  entry: Run[] | null;
  passages: Passage[];
  mention: HTMLElement;
  rect: DOMRect;
}

/** What a mention leads to, or null. */
export function openLookup(page: ReaderPage, mention: HTMLElement): OpenLookup | null {
  const target = targetOf(page.targets, mention.dataset.mention!);
  const first = target && page.passages[target.passage];
  if (!target || !first) return null;
  const openedFrom = { mention, rect: mention.getBoundingClientRect() };
  if (target.item !== undefined) {
    const entry = first.kind === 'list' ? first.items[target.item] : undefined;
    return entry ? { name: 'Reference', entry, passages: [], ...openedFrom } : null;
  }
  const passages = [first, ...(target.also ?? []).flatMap((at) => page.passages[at] ?? [])];
  return { name: nameOf(passages), entry: null, passages, ...openedFrom };
}

/** The card's name for screen readers. An algorithm arrives as a figure with only a caption. */
function nameOf([first, ...rest]: Passage[]): string {
  switch (first!.kind) {
    case 'equation': return 'Equation';
    case 'heading': return 'Section';
    case 'table': return 'Table';
    case 'figure': return first!.images.length || first!.missing ? 'Figure' : rest.length ? 'Table' : 'Passage';
    default: return 'Passage';
  }
}

/** Shows something already in the paper beside its mention. It is not modal, so the paper can still be read. */
export function LookupCard({ lookup, figures, figureUrl, onClose }: {
  lookup: OpenLookup;
  figures: FigureState[];
  figureUrl: (index: number) => string;
  /** `clicked` means a click elsewhere closed it, which may have given another control the focus. */
  onClose: (clicked?: 'clicked') => void;
}) {
  const { name, entry, passages, mention, rect } = lookup;
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => card.current!.focus({ preventScroll: true }), [mention]);
  // A layout effect, so the listeners go at the same moment as the card.
  useLayoutEffect(() => {
    const resize = () => onClose();
    let startedInside = false;
    const press = (event: PointerEvent) => { startedInside = card.current!.contains(event.target as Node); };
    // A click, not a press, so the browser has already moved the focus to what was clicked. Selecting
    // text in the card may end outside it. The paper handles clicks on its mentions.
    const click = (event: MouseEvent) => {
      const at = event.target as Element;
      if (!startedInside && !card.current!.contains(at) && !at.closest('[data-mention]')) onClose('clicked');
      startedInside = false;
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose(); };
    document.addEventListener('pointerdown', press);
    document.addEventListener('click', click);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', press);
      document.removeEventListener('click', click);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', resize);
    };
  }, [onClose]);

  // Only the checked number is used, never an address in the paper.
  const number = entry && CITED_ARXIV.exec(runsText(entry))?.[1];
  const below = rect.bottom < innerHeight / 2;
  // Variables, so the narrow layout can ignore them.
  const place = {
    '--left': `${rect.left}px`,
    '--top': below ? `${rect.bottom + 8}px` : 'auto',
    '--bottom': below ? 'auto' : `${innerHeight - rect.top + 8}px`,
    '--room': `${(below ? innerHeight - rect.bottom : rect.top) - 16}px`,
  } as CSSProperties;
  return (
    <div ref={card} className={`lookup-card${entry ? '' : ' wide'}`} role="dialog" aria-label={name} tabIndex={-1} style={place}>
      {entry && <p><Runs runs={entry} /></p>}
      {passages.map((passage, index) => {
        const drawn = <PlainPassage key={index} passage={passage} figures={figures} figureUrl={figureUrl} />;
        return passage.kind === 'table' ? <Fitted key={index}>{drawn}</Fitted> : drawn;
      })}
      {number && <p><a href={`https://arxiv.org/abs/${number}`} target="_blank" rel="noopener noreferrer">arXiv ↗</a></p>}
    </div>
  );
}

/** Smaller than this can't be read, so a wider table scrolls instead. */
const SMALLEST = 0.4;

/** Shrinks a table to the card's width. The card closes when the window is resized, so once is enough. */
function Fitted({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const table = box.current!.querySelector('table')!;
    let scale = 1;
    // Text doesn't shrink in exact proportion, so the first scale can be slightly too large.
    for (let tries = 0; tries < 3; tries++) {
      table.style.zoom = String(scale);
      const spare = box.current!.clientWidth / table.getBoundingClientRect().width;
      if (spare >= 1 || scale === SMALLEST) return;
      scale = Math.max(SMALLEST, scale * spare * 0.995);
    }
    table.style.zoom = String(scale);
  }, [children]);
  return <div ref={box} className="fitted">{children}</div>;
}

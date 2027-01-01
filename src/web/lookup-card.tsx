import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import { runsText, type ReaderPage, type Run } from '../shared/reader.ts';
import { ARXIV_NUMBER } from '../shared/types.ts';
import { Runs, targetOf } from './passages.tsx';

/** The number needs one of these before it, because parts of other identifiers look the same. */
const CITED_ARXIV = new RegExp(
  String.raw`(?:arxiv(?:\.org\/(?:abs|html|pdf)\/|\s+preprint|\s*[:.])?\s*|(?<![\w/])abs\/|external links:(?:\s*\w+,)*\s*)(${ARXIV_NUMBER})(?!\d)`, 'i',
);

/** An open card: the mention it was opened from, and where that was on the screen. */
export interface OpenLookup { entry: Run[]; mention: HTMLElement; rect: DOMRect }

/** The reference a mention leads to, or null. */
export function openLookup(page: ReaderPage, mention: HTMLElement): OpenLookup | null {
  const target = targetOf(page.targets, mention.dataset.mention!);
  const passage = target && page.passages[target.passage];
  const entry = passage?.kind === 'list' && target?.item !== undefined ? passage.items[target.item] : undefined;
  return entry ? { entry, mention, rect: mention.getBoundingClientRect() } : null;
}

/** Shows something already in the paper beside its mention. It is not modal, so the paper can still be read. */
export function LookupCard({ lookup, onClose }: {
  lookup: OpenLookup;
  /** `clicked` means a click elsewhere closed it, which may have given another control the focus. */
  onClose: (clicked?: 'clicked') => void;
}) {
  const { entry, mention, rect } = lookup;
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
  const number = CITED_ARXIV.exec(runsText(entry))?.[1];
  const below = rect.bottom < innerHeight / 2;
  // Variables, so the narrow layout can ignore them.
  const place = {
    '--left': `${rect.left}px`,
    '--top': below ? `${rect.bottom + 8}px` : 'auto',
    '--bottom': below ? 'auto' : `${innerHeight - rect.top + 8}px`,
    '--room': `${(below ? innerHeight - rect.bottom : rect.top) - 16}px`,
  } as CSSProperties;
  return (
    <div ref={card} className="lookup-card" role="dialog" aria-label="Reference" tabIndex={-1} style={place}>
      <p><Runs runs={entry} /></p>
      {number && <p><a href={`https://arxiv.org/abs/${number}`} target="_blank" rel="noopener noreferrer">arXiv ↗</a></p>}
    </div>
  );
}

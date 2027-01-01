// Finds a note's passage in a version of a paper. The server runs it, for the screen and for bots.

export interface Anchor {
  /** arXiv's element ID, or null for a passage without one. */
  passageId: string | null;
  quote: string;
  /** Up to `CONTEXT` characters on each side of the quote, when it was written. */
  before: string;
  after: string;
}

/** Where a note was found: a passage's position in the version, and a range of its plain text. */
export interface Place {
  passage: number;
  start: number;
  end: number;
}

export const CONTEXT = 32;

interface Searchable { id: string | null; text: string }

/**
 * Tries the passage with the note's ID, then the whole version. Only spacing may differ: a reworded
 * quote is not found, so a note never lands on the wrong words.
 */
export function findNote(anchor: Anchor, passages: Searchable[]): Place | null {
  const quote = squash(anchor.quote).text.trim();
  if (!quote) return null;
  const before = squash(anchor.before).text;
  const after = squash(anchor.after).text;
  const search = (indexes: number[]) => best(indexes.flatMap((index) => places(index, passages[index]!.text, quote, before, after)));
  const all = passages.map((_, index) => index);
  const withId = anchor.passageId === null ? [] : all.filter((index) => passages[index]!.id === anchor.passageId);
  return search(withId) ?? search(all);
}

interface Scored extends Place { score: number }

function places(passage: number, text: string, quote: string, before: string, after: string): Scored[] {
  const squashed = squash(text);
  const found: Scored[] = [];
  for (let at = squashed.text.indexOf(quote); at >= 0; at = squashed.text.indexOf(quote, at + 1)) {
    const score = sameEnd(before, squashed.text.slice(0, at)) + sameStart(after, squashed.text.slice(at + quote.length));
    found.push({ passage, start: squashed.map[at]!, end: squashed.map[at + quote.length - 1]! + 1, score });
  }
  return found;
}

/** The first of the best, so ties go to the earliest place. */
function best(found: Scored[]): Place | null {
  const top = found.reduce<Scored | null>((chosen, one) => (!chosen || one.score > chosen.score ? one : chosen), null);
  return top && { passage: top.passage, start: top.start, end: top.end };
}

function sameEnd(a: string, b: string): number {
  let count = 0;
  while (count < a.length && count < b.length && a[a.length - 1 - count] === b[b.length - 1 - count]) count++;
  return count;
}

function sameStart(a: string, b: string): number {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count++;
  return count;
}

/** Collapses each run of spaces to one, remembering where each character came from. */
function squash(text: string): { text: string; map: number[] } {
  let squashed = '';
  const map: number[] = [];
  for (let index = 0; index < text.length; index++) {
    const space = /\s/.test(text[index]!);
    if (space && squashed.endsWith(' ')) continue;
    squashed += space ? ' ' : text[index];
    map.push(index);
  }
  return { text: squashed, map };
}

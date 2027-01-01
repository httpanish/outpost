import { describe, expect, it } from 'vitest';
import { findNote } from '../src/shared/anchor.ts';

const passages = [
  { id: 'abstract', text: 'We study grokking.' },
  { id: 'S1.p1', text: 'The slow component of the gradient is responsible for generalization.' },
  { id: 'S2.p1', text: 'A filter with a window of 100. A filter with a window of 200.' },
  { id: null, text: 'Unlabelled passage about the slow component of the gradient.' },
];

describe('finding a note again', () => {
  it('finds the quote in the passage with its ID', () => {
    expect(findNote({ passageId: 'S1.p1', quote: 'slow component', before: 'The ', after: ' of the' }, passages))
      .toEqual({ passage: 1, start: 4, end: 18 });
  });

  it('uses the surroundings to choose between repeats in a passage', () => {
    expect(findNote({ passageId: 'S2.p1', quote: 'A filter', before: 'window of 100. ', after: ' with a window of 200' }, passages))
      .toEqual({ passage: 2, start: 31, end: 39 });
  });

  it('searches the whole version when the ID has moved', () => {
    expect(findNote({ passageId: 'S9.p9', quote: 'responsible for generalization', before: 'gradient is ', after: '.' }, passages))
      .toEqual({ passage: 1, start: 38, end: 68 });
  });

  it('searches the whole version when the passage with its ID no longer holds the quote', () => {
    expect(findNote({ passageId: 'S2.p1', quote: 'We study', before: '', after: ' grokking' }, passages))
      .toEqual({ passage: 0, start: 0, end: 8 });
  });

  it('picks the place in the paper whose surroundings match best', () => {
    expect(findNote({ passageId: null, quote: 'slow component of the gradient', before: 'about the ', after: '.' }, passages))
      .toEqual({ passage: 3, start: 29, end: 59 });
  });

  it('ignores changes in spacing', () => {
    const respaced = [{ id: 'S1.p1', text: 'The  slow\ncomponent of the gradient.' }];
    expect(findNote({ passageId: 'S1.p1', quote: 'slow component', before: 'The ', after: ' of' }, respaced))
      .toEqual({ passage: 0, start: 5, end: 19 });
  });

  it('reports a quote that is gone', () => {
    expect(findNote({ passageId: 'S1.p1', quote: 'λ = 5 for MNIST', before: '', after: '' }, passages)).toBeNull();
  });
});

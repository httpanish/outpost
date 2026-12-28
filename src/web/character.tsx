import type { ReactNode } from 'react';
import type { Colour, Shape } from '../shared/types.ts';
import { useStore } from './store.ts';

const DRAWN: Record<Shape, ReactNode> = {
  circle: <circle cx="50" cy="50" r="42" />,
  square: <rect x="11" y="11" width="78" height="78" rx="9" />,
  'soft-square': <rect x="9" y="9" width="82" height="82" rx="27" />,
  capsule: <rect x="4" y="22" width="92" height="56" rx="28" />,
  pebble: <path d="M20 26C36 6 74 8 88 32s4 50-24 56S12 82 8 60s2-22 12-34Z" />,
  hexagon: <path d="M29 12h42l23 38-23 38H29L6 50Z" />,
  pentagon: <path d="M50 8l43 32-16 50H23L7 40Z" />,
  diamond: <path d="M50 5l45 45-45 45L5 50Z" />,
  cloud: <path d="M27 82a22 22 0 0 1-6-43 30 30 0 0 1 57-5 24 24 0 0 1-3 48Z" />,
  triangle: <path d="M50 12l43 74H7Z" />,
};

/** Decorative: the bot's name is always written beside it. */
export function Character({ shape, colour, size }: { shape: Shape; colour: Colour; size: 'small' | 'large' }) {
  const hasImage = useStore().images.includes(shape);
  const url = `url("/characters/${shape}.webp")`;
  return (
    <span className={`character ${size} colour-${colour}`} aria-hidden="true">
      {hasImage && <span className="character-image" style={{ backgroundImage: url, maskImage: url }} />}
      <svg viewBox="0 0 100 100">
        {!hasImage && <g className="character-shape">{DRAWN[shape]}</g>}
        <g className="character-eyes">
          <rect x="35" y="47" width="10" height="18" rx="5" />
          <rect x="55" y="47" width="10" height="18" rx="5" />
        </g>
      </svg>
    </span>
  );
}

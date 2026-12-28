import { useId } from 'react';
import type { Notice } from '../shared/types.ts';

const BADGES: Record<Notice, { text: string; tone: 'bad' | 'warn' | 'plain' }> = {
  retracted: { text: 'Retracted', tone: 'bad' },
  withdrawn: { text: 'Withdrawn or removed', tone: 'warn' },
  retraction_notice: { text: 'Retraction notice, may be replaced', tone: 'warn' },
  none: { text: 'No notice found', tone: 'plain' },
  unknown: { text: 'Status unknown', tone: 'plain' },
};

export const isWarning = (notice: Notice) => BADGES[notice].tone !== 'plain';

/** What OpenAlex has on record about a paper. */
export function StatusBadge({ notice }: { notice: Notice }) {
  const tip = useId();
  const { text, tone } = BADGES[notice];
  if (notice !== 'none') return <span className={`badge ${tone}`}>{text}</span>;
  return (
    <span className="explained">
      <span className={`badge ${tone}`} tabIndex={0} aria-describedby={tip}>{text}</span>
      <span className="tip" role="tooltip" id={tip}>
        OpenAlex has no retraction or withdrawal on record. This doesn't mean the paper is correct.
      </span>
    </span>
  );
}

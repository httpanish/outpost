import { useLayoutEffect, useState, type ReactNode } from 'react';
import type { Part } from '../shared/types.ts';
import { BookIcon, CheckIcon, ChevronIcon, CloseIcon, DotIcon, DownloadIcon, GlobeIcon, ListIcon, SearchIcon } from './icons.tsx';

export type Step = Extract<Part, { type: 'activity' }>;

/** Labels come from the engine and are saved with old messages. An unknown one gets a plain dot. */
const ICONS: [start: string, icon: () => ReactNode][] = [
  ['Searching the web', GlobeIcon],
  ['Searching the paper', SearchIcon],
  ['Searching for papers', SearchIcon],
  ['Reading the paper', BookIcon],
  ['Getting ', DownloadIcon],
  ['Checking ', ListIcon],
];
function StepIcon({ label }: { label: string }) {
  const Icon = ICONS.find(([start]) => label.startsWith(start))?.[1] ?? DotIcon;
  return <Icon />;
}

export const Spinner = () => <span className="spinner" aria-hidden="true" />;

/** Consecutive tool calls in a reply. They start open while `current`, then fold into one line. */
export function Steps({ steps, streaming, current, onToggle }: {
  steps: Step[];
  streaming: boolean;
  /** Nothing has followed these steps, and the reply did not complete. */
  current: boolean;
  /** The reader opened or closed the card, and its new height is in the page. */
  onToggle: () => void;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? current;
  useLayoutEffect(() => {
    if (chosen !== null) onToggle();
  }, [chosen, onToggle]);
  // A step still running in a reply that has ended was cut off.
  const stateOf = (step: Step) => (step.state === 'running' && !streaming ? 'failed' : step.state);
  const running = steps.some((step) => stateOf(step) === 'running');
  const finished = steps.filter((step) => stateOf(step) !== 'running').length;
  const failed = steps.filter((step) => stateOf(step) === 'failed').length;
  const labels = [...new Set(steps.map((step) => step.label))];
  return (
    <div className="steps">
      <button type="button" className="steps-summary" aria-expanded={open} onClick={() => setChosen(!open)}>
        {!open && <span className="step-icons">{labels.slice(0, 4).map((label) => <span key={label}><StepIcon label={label} /></span>)}</span>}
        <span className="steps-count">{steps.length} {steps.length === 1 ? 'step' : 'steps'}</span>
        {running && <span className="steps-progress"><Spinner />{finished} of {steps.length}</span>}
        {!open && <span className="steps-labels">{labels.join(', ')}</span>}
        {!open && failed > 0 && <span className="steps-failed">{failed} not finished</span>}
        <ChevronIcon />
      </button>
      {open && (
        <ul className="steps-card">
          {steps.map((step) => {
            const state = stateOf(step);
            return (
              <li key={step.id} className={`step ${state}`}>
                <span className="step-state">{state === 'running' ? <Spinner /> : state === 'done' ? <CheckIcon /> : <CloseIcon />}</span>
                <span className="step-label">{step.label}</span>
                {state !== 'done' && <span className="step-note">{state === 'running' ? 'Working' : 'Not finished'}</span>}
                {step.detail && <span className="step-detail"><StepIcon label={step.label} /><span>{step.detail}</span></span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

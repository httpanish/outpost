import katex from 'katex';
import 'katex/dist/katex.min.css';
import { useLayoutEffect, useRef } from 'react';

/** Drawn straight into the page: turning KaTeX's output into HTML text would break the content policy. */
export function Equation({ tex, display }: { tex: string; display: boolean }) {
  const element = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    katex.render(tex, element.current!, { displayMode: display, throwOnError: false });
  }, [tex, display]);
  return <span ref={element} />;
}

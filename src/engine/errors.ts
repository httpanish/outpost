import type { EngineError, ErrorCode } from '../shared/types.ts';

type EngineCode = Exclude<ErrorCode, 'paper_not_found' | 'arxiv_unavailable'>;

const MESSAGES: Record<EngineCode, string> = {
  not_installed: "Claude Code isn't installed. Install it, then check again in Settings.",
  signed_out: 'Claude Code is signed out. Run `claude auth login` in a terminal, then try again.',
  plan_limit: "You've reached your Claude plan limit.",
  offline: "Outpost can't reach Claude. Check your internet connection, then try again.",
  model_unavailable: "This model isn't available on your account. Choose another.",
  unknown: 'Claude stopped unexpectedly. Try again.',
};

/** The screen adds the reset time, so it appears in the reader's own time zone. */
export function engineError(code: EngineCode, resetsAt?: number): EngineError {
  return { code, message: MESSAGES[code], ...(resetsAt === undefined ? {} : { resetsAt }) };
}

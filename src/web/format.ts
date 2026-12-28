import type { Bot, EngineError, Status } from '../shared/types.ts';

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

export function shortTime(at: number, now = new Date()): string {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (at >= midnight.getTime()) return clock.format(at);
  if (at >= yesterday.getTime()) return 'Yesterday';
  return day.format(at);
}

export function errorText(error: EngineError, now = new Date()): string {
  if (!error.resetsAt) return error.message;
  const reset = new Date(error.resetsAt);
  const today = reset.toDateString() === now.toDateString();
  return `${error.message} It resets at ${clock.format(reset)}${today ? '' : ` on ${day.format(reset)}`}.`;
}

/** Why Claude Code can't be used yet, if the last check found a reason. */
export function setupProblem(status: Status | null): string {
  if (status && !status.installed) return "Claude Code isn't installed.";
  return status?.signedIn === false ? 'Claude Code is signed out.' : '';
}

/** One line of plain text for the bot list. */
export function preview(bot: Bot): string {
  if (bot.replying) return 'Replying…';
  if (!bot.lastMessage) return 'No messages yet';
  const text = bot.lastMessage.text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`#>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return "The reply didn't finish";
  return bot.lastMessage.sender === 'user' ? `You: ${text}` : text;
}

export function newestFirst(bots: Bot[]): Bot[] {
  const at = (bot: Bot) => bot.lastMessage?.at ?? bot.createdAt;
  return [...bots].sort((a, b) => at(b) - at(a));
}

/** For the line under a note. */
export function noteDay(at: number, now = new Date()): string {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (at >= midnight.getTime()) return 'today';
  if (at >= yesterday.getTime()) return 'yesterday';
  return day.format(at);
}

// Types used by the engine, the server and the screen.

export type Part =
  | { id: string; type: 'text'; text: string }
  | {
      id: string;
      type: 'activity';
      label: string;
      detail?: string;
      state: 'running' | 'done' | 'failed';
    }
  | { id: string; type: 'paper'; paper: PaperCard };

/** The notice shown while Claude Code retries a lost connection. It is an activity, but not a tool call. */
export const RETRY_PART = 'connection-retry';

export interface PaperCard {
  arxivId: string;
  version: number;
  title: string;
  authors: string[];
  /** arXiv has no readable web version, so the bot can read only the abstract. */
  abstractOnly: boolean;
}

export interface Section {
  title: string;
  /** 1 for a section, 2 for a subsection, and so on. */
  depth: number;
  text: string;
}

export interface Paper extends PaperCard {
  abstract: string;
  sections: Section[];
  /** Missing until OpenAlex has been checked. */
  notice?: Notice;
}

/**
 * What OpenAlex has on record. `withdrawn` can also mean removed or replaced, and `retraction_notice`
 * that a corrected version stands. It doesn't say who acted, or why.
 */
export type Notice = 'retracted' | 'withdrawn' | 'retraction_notice' | 'none' | 'unknown';

export interface PaperStatus {
  arxivId: string;
  notice: Notice;
  /** An OpenAlex page with more about the paper or its notice. */
  detailsUrl: string | null;
  /** UTC milliseconds. 0 if no check has worked yet. */
  checkedAt: number;
}

/** A paper found by searching. */
export interface PaperMatch {
  arxivId: string;
  title: string;
  authors: string[];
  year: number;
  citations: number;
  abstract: string | null;
  notice: Notice;
}

/** A search result shown to the user. */
export interface FoundPaper extends PaperMatch {
  /** Already in the chat. */
  added: boolean;
}

/** The number in an arXiv link, without a version. Older ones start with a subject, such as `math/0211159`. */
export const ARXIV_NUMBER = String.raw`(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})`;

export const authorList = (authors: string[]) =>
  `${authors.slice(0, 3).join(', ')}${authors.length > 3 ? ` and ${authors.length - 3} more` : ''}`;

export const paperId = ({ arxivId, version }: Pick<Paper, 'arxivId' | 'version'>) => `${arxivId}v${version}`;

/** Reads what `paperId` wrote, or null. */
export function readPaperId(text: string): Pick<Paper, 'arxivId' | 'version'> | null {
  const found = new RegExp(String.raw`^(${ARXIV_NUMBER})v([1-9]\d{0,3})$`).exec(text);
  return found ? { arxivId: found[1]!, version: Number(found[2]) } : null;
}

export type ErrorCode =
  | 'not_installed'
  | 'signed_out'
  | 'plan_limit'
  | 'offline'
  | 'model_unavailable'
  | 'paper_not_found'
  | 'arxiv_unavailable'
  | 'unknown';

export interface EngineError {
  code: ErrorCode;
  message: string;
  /** UTC milliseconds. */
  resetsAt?: number;
}

export type PartChange =
  | { type: 'part'; part: Part }
  | { type: 'text'; partId: string; text: string }
  | { type: 'remove'; partId: string };

export interface EngineStatus {
  installed: boolean;
  version: string | null;
  /** False when older than the version Outpost was tested with. */
  versionTested: boolean;
  /** Null when Claude Code's answer could not be understood. */
  signedIn: boolean | null;
  plan: string | null;
}

export interface Model {
  id: string;
  name: string;
}

export const SHAPES = [
  'circle', 'square', 'soft-square', 'capsule', 'pebble',
  'hexagon', 'pentagon', 'diamond', 'cloud', 'triangle',
] as const;
export type Shape = (typeof SHAPES)[number];

export const COLOURS = ['blue', 'orange', 'green', 'purple', 'pink', 'red', 'amber', 'teal'] as const;
export type Colour = (typeof COLOURS)[number];

export const LIMITS = { name: 40, role: 40, instructions: 8_000, message: 50_000 } as const;

export interface BotFields {
  name: string;
  role: string;
  shape: Shape;
  colour: Colour;
  model: string;
  instructions: string;
}

export interface Bot extends BotFields {
  id: string;
  createdAt: number;
  lastMessage: { sender: 'user' | 'bot'; text: string; at: number } | null;
  replying: boolean;
}

export type MessageStatus = 'streaming' | 'complete' | 'stopped' | 'interrupted' | 'failed';

export interface Message {
  seq: number;
  id: string;
  sender: 'user' | 'bot';
  parts: Part[];
  status: MessageStatus;
  error: EngineError | null;
  revision: number;
  createdAt: number;
}

export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
}

/** A page of messages, with what is known about the papers in the chat. */
export interface ChatPage extends MessagePage {
  statuses: PaperStatus[];
}

export type ServerEvent =
  | { type: 'paper-status'; status: PaperStatus }
  /** A paper's notes changed, in any version. */
  | { type: 'notes'; arxivId: string }
  /** `paper` is the version, as `paperId` writes it. */
  | { type: 'paper-figure'; paper: string; index: number; state: 'ready' | 'missing' }
  | { type: 'bot'; bot: Bot }
  | { type: 'bot-deleted'; botId: string }
  | { type: 'chat-reset'; botId: string }
  | { type: 'message'; botId: string; message: Message }
  | { type: 'message-change'; botId: string; messageId: string; revision: number; change: PartChange };

export interface Status extends EngineStatus {
  dataFolder: string;
}

export function messageText(parts: Part[]): string {
  return parts
    .flatMap((part) => (part.type === 'text' && part.text ? [part.text] : []))
    .join('\n\n');
}

/** Apply one change to a reply. The server and the screen must agree on this. */
export function applyChange(parts: Part[], change: PartChange): Part[] {
  switch (change.type) {
    case 'part': {
      const exists = parts.some((part) => part.id === change.part.id);
      return exists
        ? parts.map((part) => (part.id === change.part.id ? change.part : part))
        : [...parts, change.part];
    }
    case 'text':
      return parts.map((part) =>
        part.id === change.partId && part.type === 'text'
          ? { ...part, text: part.text + change.text }
          : part,
      );
    case 'remove':
      return parts.filter((part) => part.id !== change.partId);
  }
}

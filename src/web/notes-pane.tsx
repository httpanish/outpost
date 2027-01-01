import { useEffect, useRef, useState } from 'react';
import { NOTE_LIMITS, type PlacedNote, type ReaderPage } from '../shared/reader.ts';
import { paperId } from '../shared/types.ts';
import { Confirm } from './dialog.tsx';
import { noteDay } from './format.ts';
import { Text } from './message.tsx';
import type { ReaderFeed } from './reader-data.ts';

/** A note being written, before it is saved. */
export interface DraftNote { passage: number; start: number; end: number; quote: string }

export function NotesPane({ feed, page, draft, focused, onFocus, onShow, onOpenVersion, onDraftDone }: {
  feed: ReaderFeed;
  page: ReaderPage;
  draft: DraftNote | null;
  focused: string | null;
  onFocus: (id: string) => void;
  /** Scrolls to a note's passage. */
  onShow: (note: PlacedNote) => void;
  onOpenVersion: (version: number) => void;
  onDraftDone: () => void;
}) {
  const found = feed.notes.filter((note) => note.place)
    .sort((a, b) => a.place!.passage - b.place!.passage || a.place!.start - b.place!.start || a.createdAt - b.createdAt);
  const missing = feed.notes.filter((note) => !note.place);
  const { version } = page.paper;
  return (
    <aside className="notes-pane" aria-label="Notes">
      <h2>Notes · {feed.notes.length}</h2>
      {draft && <NewNote key={`${draft.passage}-${draft.start}-${draft.end}`} feed={feed} draft={draft} onDone={onDraftDone} />}
      {!draft && !feed.notes.length && <p className="hint">Select text in the paper to highlight it or add a note.</p>}
      {found.length > 0 && (
        <ol className="notes">
          {found.map((note) => (
            <NoteCard key={note.id} note={note} feed={feed} current={version} focused={focused === note.id}
              onShow={() => { onFocus(note.id); onShow(note); }} onOpenVersion={onOpenVersion} />
          ))}
        </ol>
      )}
      {missing.length > 0 && (
        <>
          <h3>Not found in this version</h3>
          <ol className="notes">
            {missing.map((note) => (
              <NoteCard key={note.id} note={note} feed={feed} current={version} focused={focused === note.id}
                onShow={() => onFocus(note.id)} onOpenVersion={onOpenVersion} />
            ))}
          </ol>
        </>
      )}
    </aside>
  );
}

function NewNote({ feed, draft, onDone }: { feed: ReaderFeed; draft: DraftNote; onDone: () => void }) {
  const [problem, setProblem] = useState('');
  async function save(text: string) {
    setProblem('');
    try {
      await feed.addNote(draft.passage, draft.start, draft.end, text);
      onDone();
    } catch {
      setProblem("Couldn't save this note. Try again.");
    }
  }
  return (
    <div className="note-card editing">
      <blockquote className="note-quote">{draft.quote}</blockquote>
      <NoteEditor initial="" label="New note" onSave={save} onCancel={onDone} problem={problem} />
    </div>
  );
}

function NoteCard({ note, feed, current, focused, onShow, onOpenVersion }: {
  note: PlacedNote;
  feed: ReaderFeed;
  current: number;
  focused: boolean;
  onShow: () => void;
  onOpenVersion: (version: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [problem, setProblem] = useState('');
  const card = useRef<HTMLLIElement>(null);
  useEffect(() => { if (focused) card.current?.scrollIntoView({ block: 'nearest' }); }, [focused]);

  async function save(text: string) {
    setProblem('');
    try {
      await feed.editNote(note.id, text);
      setEditing(false);
    } catch {
      setProblem("Couldn't save this note. Try again.");
    }
  }

  const elsewhere = note.version !== current;
  const where = [elsewhere ? `Written on v${note.version}` : `v${note.version}`, note.sectionTitle, noteDay(note.createdAt)].join(' · ');
  return (
    <li ref={card} className={`note-card${focused ? ' focused' : ''}${note.place ? '' : ' missing'}`}>
      <button type="button" className="note-quote" onClick={onShow} title={note.place ? 'Show in the paper' : undefined}>
        {note.quote}
      </button>
      {editing
        ? <NoteEditor initial={note.text} label="Edit note" onSave={save} onCancel={() => setEditing(false)} problem={problem} />
        : note.text && <div className="markdown note-text"><Text text={note.text} /></div>}
      <p className="hint">{where}</p>
      {!note.place && (
        <p className="note-missing">
          Not found in v{current}.{' '}
          {note.originalSaved && elsewhere && (
            <button type="button" className="link" onClick={() => onOpenVersion(note.version)}>Show in v{note.version}</button>
          )}
        </p>
      )}
      {!editing && (
        <div className="note-actions">
          <button type="button" className="quiet" onClick={() => setEditing(true)}>Edit</button>
          <button type="button" className="quiet danger" onClick={() => setDeleting(true)}>Delete</button>
        </div>
      )}
      {deleting && (
        <Confirm title="Delete this note?" text={`"${note.quote}"`} action="Delete" danger
          onConfirm={() => feed.deleteNote(note.id)} onCancel={() => setDeleting(false)} />
      )}
    </li>
  );
}

function NoteEditor({ initial, label, onSave, onCancel, problem }: {
  initial: string;
  label: string;
  onSave: (text: string) => Promise<void>;
  onCancel: () => void;
  problem: string;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    await onSave(text);
    setSaving(false);
  }
  return (
    <form className="note-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <textarea aria-label={label} autoFocus value={text} maxLength={NOTE_LIMITS.text} rows={3}
        placeholder="Leave empty to just highlight" onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
        }} />
      {problem && <p className="problem" role="alert">{problem}</p>}
      <div className="actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary" disabled={saving}>Save</button>
      </div>
    </form>
  );
}

/** How a quote is written into a chat or copied: the words, then where they come from. */
export function quoteLine(page: ReaderPage, quote: string, section: string): string {
  const title = page.paper.title.split(':')[0]!.trim();
  const short = title.length > 60 ? `${title.slice(0, 60).trimEnd()}…` : title;
  return `"${quote}" (${short}, arXiv ${paperId(page.paper)}, ${section})`;
}

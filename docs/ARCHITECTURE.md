# Architecture

How Outpost is put together, for anyone about to change it. This file covers only what rarely changes: where things live, how the parts connect, and the rules the code relies on. What unfinished features should do is in their specs, linked from the [roadmap](ROADMAP.md). Why the larger choices were made is in [ADRs](adr/).

## Bird's-eye view

Outpost is a local web app. You chat with bots, and each bot is a Claude Code session running on your own computer under your own sign-in.

```
src/web (React) ⇄ REST + one SSE stream ⇄ src/server ⇄ src/engine ⇄ Agent SDK ⇄ claude process per active chat
                                              └ SQLite
```

A message goes like this:

1. The screen posts it to the server.
2. The server saves it, creates an empty bot reply and hands the turn to the engine.
3. The engine runs Claude Code and turns its SDK messages into small changes to the reply.
4. The server applies each change to its live copy of the reply, sends it to every open tab over the event stream, and saves it to the database now and then.
5. The reply ends with one `end` event.

The server owns the reply from start to finish, so the reply continues with no tab open.

## Codemap

### `src/shared`

Types and small helpers used by both sides: messages and their parts, papers, bots, the server's events, and error codes. A shape the server and the screen both handle belongs here.

- `reader.ts` holds the reader's passages and notes, the targets that mentions lead to, and the plain text form of a passage. Offsets in notes and selections count characters of that form.
- `anchor.ts` finds a note's passage again in any version of a paper.

### `src/engine`

The only code that knows about Claude Code. It exposes the `Engine` interface from `index.ts`: send a turn and get events back, stop, close, delete a session, and report setup status and models.

- `index.ts` keeps one Claude Code process per active chat and closes it after a period of idleness. To continue a chat it tries the best way first: the running process, then resuming the saved session, then a new session given recent history.
- `options.ts` holds the system prompt and `sessionOptions`, which set everything a bot is allowed to do.
- `translate.ts` turns SDK messages into reply changes and the final outcome.
- `paper-tools.ts` is the in-process MCP server that gives bots their paper and notes tools. It reaches papers and notes only through the `Library` interface, which the server provides.
- `setup.ts` finds the `claude` executable and checks the sign-in.

### `src/server`

A Hono app on Node's HTTP server, bound to `127.0.0.1`.

- `server.ts` wires everything together at start-up and shuts it down. Tests call `startServer` with fakes.
- `app.ts` holds the REST routes. Routes stay thin and call into `Chats`.
- `chats.ts` is the core. It holds the replies in progress, runs each one against the engine, and applies the limits on papers and searches per reply. It also guards against a chat being deleted or restarted while work is going on.
- `db.ts` is the only file that touches SQLite. Its migrations list moves the schema forward.
- `events.ts` is the single server-sent event stream shared by all tabs.
- `arxiv.ts` and `paper-text.ts` fetch papers and parse them into sections for bots and passages for the reader. `arxiv.ts` also downloads PDFs and figures, through the same queue.
- `reader.ts` owns what the reader shows: passages for papers saved before it, figures, the original PDF and notes. `paper-files.ts` keeps the PDFs and figures. `openalex.ts` searches for papers and fetches retraction notices. `paper-statuses.ts` keeps each paper's status current.
- `security.ts` holds the request checks, security headers and content security policy.
- `static.ts` serves the built screen from `dist/` and the optional placeholder images.

### `src/web`

The React screen, built by Vite.

- `store.ts` is the one `Store`. It holds bots, settings, paper statuses and reader feeds, and talks to the server.
- `chat-feed.ts` keeps one chat's messages in step with the event stream. `reader-data.ts` does the same for one version of a paper in the reader.
- `papers.tsx` lists every saved paper, so notes stay reachable after their chats are gone. The reader opened from it has no bot.
- `passages.tsx` draws passages so that every piece of text carries its plain-text offset, and turns a selection back into offsets.
- `lookup-card.tsx` shows what a mention leads to in a card beside the text.
- The `.tsx` files are components that read from the store and call its methods. `route.ts` is a small router built on the browser's history.

### `test`

- `engine.test.ts` runs the real engine against `fake-claude.ts`, which replays SDK message shapes recorded from real sessions.
- `server.test.ts` runs the real server against `FakeEngine`, `FakeArxiv` and `FakeOpenAlex`.
- `browser/` runs the built screen in Chrome against the same fakes.

### `scripts`

`engine-check.ts` runs the real engine against real Claude Code. `get-placeholders.ts` downloads the placeholder images.

## Invariants

The code relies on these. Breaking one rarely shows up straight away.

- **Live messages:** every change to a live message adds exactly one to its `revision` and emits one event. The screen treats a gap as a missed change and reloads the chat.
- **Engine `send`:** finishes with exactly one `end` event. Claude failures arrive there, not as exceptions.
- **No repeated work:** the engine tries another way to continue a chat only if Claude had not started answering.
- **SDK results:** `subtype` is misleading. Check first whether the reply was stopped (we asked, or `terminal_reason` starts with `aborted`), because the SDK marks those as errors. Then check `is_error`, because a signed-out reply has the subtype `success`. Anything else is complete.
- **Two IDs:** the engine's `chatId` is the conversation ID. Claude's session ID is separate and can be replaced mid-conversation.
- **Slow work, such as downloads:** the chat may be deleted or restarted meanwhile. Check that it still exists before saving.
- **Live copy first:** the reply in memory is the truth while it runs, and the database can lag behind it. On start-up, replies left unfinished are marked as interrupted.
- **Screen state:** the web `Store` is mutated in place. Call `changed()` afterwards or nothing redraws.
- **Migrations** are append-only. Never edit one that has shipped.
- **A passage's plain text never changes:** notes are found by exact quote. Anything read from the page beside the words, such as where a mention leads or an equation's number, is kept next to the text and never in it. An entry in the reference list stays part of one passage for the same reason.
- **Notes stay where they were written:** a note keeps the version, passage ID and quote it was written on. It is found again each time it is shown, and never moved or rewritten.

## Boundaries

- Only `src/engine` imports the Agent SDK. The rest of the app uses the `Engine` interface, which is why the server can be tested with `FakeEngine`.
- Only `src/server/db.ts` imports `node:sqlite`.
- Only `src/server/paper-files.ts` touches the `papers` folder in the data folder.
- The screen never draws HTML from arXiv. Passages arrive as data and React draws them.
- The engine knows nothing about arXiv, OpenAlex or the database. It sees papers only through `Library`.
- `src/web` talks to the server only through `/api` and the event stream. It imports types and helpers from `src/shared`, never from the server.
- Every outside service is reached through one class in `src/server`, and each has a fake in `test/`.

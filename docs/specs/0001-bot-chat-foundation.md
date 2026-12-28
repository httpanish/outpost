# Spec 0001: Bot chat foundation

Status: **draft for review**, 28 December 2026

**Goal:** a small bot chat app that knows about papers. It lays the foundation for Auditor and later bots, and does nothing else.

**Done when** you can start Outpost with one command, paste an arXiv link into Scout's chat, ask questions about the paper, restart, and carry on where you left off.

## Decisions

| Topic | Decision | Status |
|---|---|---|
| Direction | Papers-first app, foundations first. Prover is parked. | Agreed |
| Look | Simple bot screen modelled on [openbot.run](https://openbot.run) | Agreed |
| Characters | OpenBot's images as temporary placeholders | Agreed |
| Engine | Anthropic's Claude Agent SDK, running the user's installed Claude Code. No `open-multi-agent` code. | Agreed |
| Papers | Pasting an arXiv link adds a paper card that the bot can read | Assumed |
| Bots | Scout is built in; **+** creates more | Assumed |
| Chats | One ongoing chat per bot, with **Start fresh** | Assumed |
| Bot access | Added papers and web search only; no files or terminal | Assumed |
| Form | Local web app for one user, using their Claude Code login | Assumed |

## Screen

```
┌───┬────────────────────┬───────────────────────────────┐
│ ● │ Search           + │ ◆ Scout · Research   Sonnet ▾ │
│   ├────────────────────┼───────────────────────────────┤
│   │ ◆ Scout  Research  │ ┌ Paper ────────────────────┐ │
│   │   Last message…    │ │ Grokfast          arXiv ↗ │ │
│   │                    │ └───────────────────────────┘ │
│   │                    │ Bot reply…                    │
│ ⚙ │                    │ + Message Scout             ↑ │
└───┴────────────────────┴───────────────────────────────┘
```

- **Rail:** Bots and Settings.
- **Bot list:** character, name, role, last message and time. Search filters by name and role.
- **Header:** the bot's name opens its settings (name, role, character, instructions, Start fresh, Delete). The model menu is beside it.
- **Chat:** Markdown, streamed replies, tool activity such as "Searching the web", and paper cards.
- **Message box:** **+** adds a paper by link. Send becomes **Stop** while the bot replies.
- **Settings:** Claude Code status, version and sign-in help, plus the data folder location.

Every control must work. There are no decorative buttons.

## Behaviour

**Messages**
- Each bot handles one message at a time. Different bots can reply at once.
- Closing the page does not stop a reply. Stopping keeps the partial text.
- If Outpost quits mid-reply, that reply is marked interrupted, with a Retry button.

**Papers**
- Accept arXiv `abs`, `html` and `pdf` links, with or without a version.
- Save the title, authors, abstract, version and web text on this computer. Adding the same version twice reuses it.
- If there is no web version, save the abstract and say on the card that the bot can only read that.
- Fetch from arXiv at most once every 3 seconds, and always link back to it.

**Start fresh** begins a new chat. Older messages stay saved but have no screen in this slice.

**Errors** need a clear message and a next step for: Claude Code missing, signed out, plan limit reached, no internet, and paper not found.

## How it works

```
Browser ⇄ Node server ⇄ SQLite
               │
               └─ Agent SDK ⇄ installed Claude Code (one per active chat)
                       └─ Outpost paper tools
```

- **Stack:** TypeScript, React with Vite, Node 22 and its built-in SQLite. That SQLite module is still marked experimental, so keep it behind one small file.
- **Server:** listens on `127.0.0.1` only and rejects requests from other sites. Replies stream with server-sent events.
- **Data folder:** `~/.outpost`.

### Data

| Table | Holds |
|---|---|
| `bots` | name, role, character, model, instructions |
| `conversations` | bot, Claude session ID, active or archived |
| `messages` | conversation, sender, content, status, time |
| `papers` | arXiv ID and version, title, authors, abstract, text by section |
| `conversation_papers` | which papers a chat can read |

Auditor can later add `jobs` and `findings` linked to the same papers.

### Claude connector

Use [`@anthropic-ai/claude-agent-sdk`](https://code.claude.com/docs/en/agent-sdk/overview), pinned to an exact version. Keep it behind one small module with **send, stop, resume and close**, so the rest of the app never touches the SDK and other AI providers can be added later.

**Sessions**

- Point `pathToClaudeCodeExecutable` at the user's installed, unmodified Claude Code. Outpost never handles their login.
- Keep a chat's session open between messages, and close it after 10 minutes idle to free memory.
- Reopen closed chats with `resume`. If that fails, start a new session using recent messages from SQLite.
- Stop uses the SDK's `interrupt()`.

**Locked-down options**

| Option | Value |
|---|---|
| `tools` | `["WebSearch"]` |
| `allowedTools` | WebSearch and Outpost's paper tools |
| `permissionMode` | `dontAsk`: anything not allowed is refused |
| `settingSources` | `[]` |
| `strictMcpConfig` | `true` |
| `extraArgs` | `{ restricted: null }`, which passes Claude Code's `--restricted` flag |
| `cwd` | An empty folder, never a downloaded repo |

**Tested** with SDK 0.3.358, Claude Code 2.1.358 and a subscription login. A planted hook and tool server ran with default options but not with these. A custom tool, several messages in one session, interrupt and resume all worked, and the bot could not read a local file.

**Terms:** the SDK falls under Anthropic's Commercial Terms. Anthropic [does not let third-party products offer Claude.ai login or plan limits](https://code.claude.com/docs/en/agent-sdk/overview) without approval, and directs them to API keys. Its pages don't directly address a personal local app like this one. **Before Outpost is shared, add API key support or get Anthropic's approval.**

### Paper tools

`add_paper`, `list_papers`, `read_paper_section` and `search_paper`. They run inside the Node server through the SDK's `createSdkMcpServer`. All are limited to the current chat. `add_paper` takes only an arXiv number, and the others only read. Paper text is treated as evidence, never as instructions.

## Placeholder images

- Use the grey shapes in `packages/ui/src/assets/plush/server/shape/` from [`openbot-hub/openbot`](https://github.com/openbot-hub/openbot), tinted per bot, with two simple eyes drawn by us.
- Copy images only, no code.
- Their licence is noncommercial, so keep them in `assets/placeholder/`, ignored by git, with a note of their source.
- Without that folder, the app falls back to plain coloured shapes.
- **Replace them before Outpost is shared or sold.**

## Not in this slice

API key support, Auditor, Prover, code repos, side-by-side reader, PDF parsing, paper search, group chats, schedules, voice, connected apps, other AI providers, desktop and mobile apps.

## Build order

1. **Engine:** SDK connector, locked-down options, stop and resume, usable from a test script.
2. **Server:** storage, bots, chats and streaming.
3. **Screen:** rail, bot list, chat and settings.
4. **Papers:** link handling, cards and paper tools.
5. **Finish:** error states and restart recovery.

## Acceptance checks

- [ ] A new checkout starts with one command after installing dependencies.
- [ ] Scout answers a question about [Grokfast](https://arxiv.org/abs/2405.20233) and names the section it used.
- [ ] Bots, chats and papers survive a restart, and Scout remembers the earlier conversation.
- [ ] A bot created with **+** follows its own instructions.
- [ ] Two bots can reply at the same time, and Stop affects only one.
- [ ] A planted hook or tool server in the working folder does not run.
- [ ] A bot asked to read a local file or run a command cannot.
- [ ] Each listed error shows a useful message.
- [ ] The app works with the placeholder images missing.

# CLAUDE.md

Outpost is a local, single-user chat app for research bots. It runs the user's installed, signed-in Claude Code through the Claude Agent SDK.

This file holds only lasting rules and traps. Details live where they stay current:

| To learn | Look in |
|---|---|
| Commands and settings | `package.json` scripts, `README.md` |
| Where things live, how the parts connect, invariants | `docs/ARCHITECTURE.md`. Read it before changing code. |
| Why a significant choice was made | `docs/adr/`, one ADR per decision. Read the ones covering your area before reversing a choice. |
| Intended behaviour, UI wording, limits, error messages | For shipped features, the code and its tests. For unfinished ones, the spec linked from `docs/ROADMAP.md`: a GitHub issue. Specs are snapshots, so the code wins once a feature ships. |
| What is being built and what comes next | `docs/ROADMAP.md`, the feature list |
| How the code works now | The code and its comments |

## Commits

Add no attribution to commit messages: no `Co-Authored-By` trailer and no "Generated with" line.

## Roadmap

`docs/ROADMAP.md` has one line per feature. Keep it current:

- **New idea:** add a line under Ideas.
- **Starting:** move the line to Now and link its spec.
- **Shipping:** tick it and move it to Done, in the same commit as the code. Write ADRs for any decisions in its spec that qualify.
- **Dropping:** delete the line.

## Running and testing

- `npm run engine-check` talks to real Claude Code and **uses the user's plan allowance**. The other tests use fakes.
- The default data folder holds the user's real chats. Set both `OUTPOST_HOME` and `OUTPOST_PORT` when running the app to try something out.
- `npx playwright test` serves the built screen from `dist/`. After changing `src/web`, run `npx vite build` first, or use `npm run test:browser`, which does both.
- `npm run dev` leaves out the content security policy. Check rendering changes with `npm start` or the browser tests.
- Automated tests never contact outside services. Each one has a fake in `test/`; a new service needs one too.

## Architecture and decisions

- `docs/ARCHITECTURE.md` holds the codemap, boundaries and invariants. Keep it true: a change that moves a folder, crosses a boundary or alters an invariant updates it in the same commit.
- A decision that is hard to reverse, surprising without context **and** a real trade-off gets an ADR in `docs/adr/`, written in the same commit as the change. `docs/agents/domain.md` gives the format. Once committed, an ADR is superseded by a new one, never rewritten.

## Safety

- **Bot permissions** are all set in `sessionOptions`, which loads no settings, hooks or MCP servers from disk. The system prompt beside it tells bots what they can do, so change the two together.
- **API keys** are stripped from Claude Code's environment, so chats use the user's sign-in and never cause API charges.
- **`claude auth status` output** contains an email address. Never log or store it.
- **Raw SDK errors** go to the server log only. The screen shows fixed messages.
- **Outside addresses** are built from a fixed host and checked or encoded values, never opened as given by a message or bot.
- **Local access:** the server binds to `127.0.0.1` and refuses requests from other sites. Its content security policy blocks inline scripts, `<style>` tags and remote resources. React `style` props still work.

## Conventions

- Equations go between double dollar signs. Single ones stay as text because they are usually prices.
- Pin dependencies to exact versions. `vite` and `tsx` are runtime dependencies because `npm start` uses them.
- Include the `.ts` or `.tsx` extension when importing local files.
- `assets/placeholder/` images are third-party and noncommercial, and the app must work without them. The folder is committed but also in `.gitignore`, so adding or renaming one needs `git add -f`.

## Agent skills

### Issue tracker

Issues and new specs are GitHub issues on `httpanish/outpost`, which is public. `docs/ROADMAP.md` is the overview. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default roles, applied as GitHub labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the root, ADRs in `docs/adr/`. See `docs/agents/domain.md`.

## Changing this file

Add something only if it would still be true after the next few features and is hard to discover from the code. Put structure and invariants in `docs/ARCHITECTURE.md`, the reasons for a choice in an ADR, behaviour still to be built in a spec, and explanations of one piece of code in a comment beside it. Leave out counts, lists of files or tools, and what has been built so far. If a change makes a line here wrong, fix or remove it in the same commit.

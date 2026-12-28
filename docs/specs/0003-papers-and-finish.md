# Spec 0003: Papers and finish

Status: **built, for review**, 28 December 2026
Parent: [Spec 0001](0001-bot-chat-foundation.md), build order steps 4 and 5. Follows [Spec 0002](0002-engine-server-screen.md).

Spec 0001 says what papers and errors must do. This records the decisions it left open.

## Papers

| Topic | Decision |
|---|---|
| Link in a message | Outpost gets the paper first, shows its card under the message, then the bot replies |
| **+** button | Adds a card without asking the bot anything |
| Paper the bot finds | The bot adds it by arXiv number, and its card appears in the reply. Up to 3 tries per reply, because each one takes several seconds. |
| Links accepted | arXiv `abs`, `html` and `pdf`, with or without a version. Up to 5 new papers per message. |
| Same paper again | A saved version is reused. A link without a version matches any version already in the chat. |
| No readable web version | Saves the abstract, and the card says so. This includes pages that load but hold under 1,000 characters of text, such as Adam's (1412.6980). |
| arXiv limits | One request at a time, 3 seconds apart. Details come from its search feed, text from its web page. |
| Failed download | For a link in a message, the reply fails with a reason. Papers from the same message that already arrived stay, so trying again gets only the rest. If the **+** form was hidden, the reason appears above the message box. |
| Start fresh | The new chat has no papers |
| Delete bot | Also deletes papers no other chat uses |

Only the paper number is taken from a link, so a message or a bot can't make Outpost open any other address.

**Saved text** is split into sections and subsections. Equations are kept as LaTeX, table rows as `a | b`, and footnotes as `[Note: …]`.

### Bot tools

| Tool | Does |
|---|---|
| `add_paper` | Gets a paper by arXiv number and lists its sections. If that fails, the bot is told why and the reply continues. |
| `list_papers` | Lists the chat's papers and their section titles |
| `read_paper_section` | Reads a section by number or title, with its subsections. Long ones come in parts of 20,000 characters. |
| `search_paper` | Returns up to 10 matching passages, each with its section title |

Each message to Claude ends with a short note listing the chat's papers, because papers can be added at any time.

### Added storage and requests

- `papers`: arXiv ID, version, title, authors, abstract, sections. `conversation_papers`: which papers a chat can read.
- `POST /bots/:id/papers` with `{ link }` adds a paper.
- `POST /bots/:id/messages/:messageId/retry` answers again.

## Equations

Bots write equations between double dollar signs. Single dollar signs stay as text, because they are usually prices. KaTeX draws them, with its fonts served by Outpost.

## Errors and recovery

- **Retry** appears on the latest reply if it failed or was interrupted. It replaces that reply in place, keeping cards for papers the bot added.
- A paper that doesn't exist has no Retry, since the same link would fail again.
- Missing or signed-out Claude Code shows **Open Settings**.
- **Offline** is reported after about 20 seconds. Left alone, Claude Code retries for about 3 minutes.
- New error codes: `paper_not_found` and `arxiv_unavailable`.

## Not tested

Reaching a real plan limit. That handling comes from the SDK's type definitions.

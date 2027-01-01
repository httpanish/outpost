<img src="assets/icon.svg" width="64" height="64" alt="">

# Outpost

A small local chat app for research bots, using the Claude Code installed on your computer.

## Start

You need Node 22.13 or newer, and [Claude Code](https://code.claude.com/docs) signed in.

```
npm install
npm start
```

Then open the address it prints. Paste an arXiv link into a chat to talk about a paper, or use **+** to search for one.

Outpost gets papers from arXiv, and searches for them and checks for retractions with [OpenAlex](https://openalex.org). OpenAlex receives only search words and arXiv numbers. Without a key, it allows about 100 searches a day, shared by everyone on your network.

| Command | Does |
|---|---|
| `npm run dev` | Starts Outpost with live reload |
| `npm test` | Tests the engine and server with a fake Claude |
| `npm run test:browser` | Tests the screen in Chrome, with a fake Claude |
| `npm run engine-check` | Checks real Claude Code. Uses a little of your plan allowance. |
| `npm run get-placeholders` | Downloads temporary character images, for noncommercial use only |

| Setting | Default |
|---|---|
| `OUTPOST_PORT` | `4317` |
| `OUTPOST_HOME` | `~/.outpost` |

How the code is organised is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Specs are linked from [docs/ROADMAP.md](docs/ROADMAP.md) and decisions are in [docs/adr](docs/adr).

Created in [T3 Code](https://t3.codes).

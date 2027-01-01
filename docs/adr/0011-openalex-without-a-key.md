# Use OpenAlex without a key for search and retraction notices

Bots had no reliable way to find a paper, and nothing showed when one had been retracted. OpenAlex covers both with CC0 data and, without a key, nothing to set up.

## Considered Options

- **Crossref**: misses arXiv papers.
- **Semantic Scholar**: its API has no retraction field.
- **Searching only titles and abstracts**: for "methods to speed up grokking" it found 1 paper, and general search found 454.

## Consequences

- Without a key there were about 100 searches a day when measured, shared by everyone on the same network, so bots have a limit per reply. If that proves too small, add an optional key in Settings.
- OpenAlex hides retracted and withdrawn papers by default, so Outpost asks for them and labels them.
- A paper's year comes from its arXiv number, because OpenAlex's dates can be years out.
- OpenAlex receives search words and arXiv numbers, never messages, bot names or account details.

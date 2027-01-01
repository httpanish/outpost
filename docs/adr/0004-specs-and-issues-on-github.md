# Keep specs and issues on GitHub, and only decisions in the repository

Specs are snapshots that go stale once a feature ships, and keeping them in `docs/specs/` meant overriding the engineering skills' default workflow. New specs and issues are GitHub issues; after shipping, the code and tests show the behaviour, and choices worth keeping become ADRs.

## Considered Options

- **Specs in `docs/specs/`, only issues on GitHub**: keeps specs in the repository, but departs from the skills' default.

## Consequences

- Exact wording, limits and layouts of shipped features are written down only in the code and tests.
- The repository is public, so specs and issues can be read before the work ships.
- Specs 0001 to 0004 became ADRs 0005 to 0013, which are therefore older than their numbers suggest. The originals are in git history, such as `git show 957d6a8:docs/specs/0001-bot-chat-foundation.md`.
- Spec 0005, the reader with notes, was removed when it shipped. Its decisions are ADRs 0002 and 0003, and its last version is `git show e49fa1b:docs/specs/0005-reader-with-notes.md`.

# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase. This repo is single-context.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/ARCHITECTURE.md`**: codemap, boundaries and invariants.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.
- **Specs**: for unfinished features, read the spec linked from `docs/ROADMAP.md`: a GitHub issue. Specs are snapshots, so for shipped features trust the code and its tests.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## Writing ADRs

Write one only when the decision is hard to reverse, surprising without context **and** the result of a real trade-off. Use the `/domain-modeling` format:

```md
# {Short title of the decision}

{1-3 sentences: what's the context, what did we decide, and why.}
```

Add **Considered Options** or **Consequences** only when they are worth remembering. Name the file `NNNN-slug.md`, numbered after the newest, and write it in the same commit as the change.

Once committed, an ADR is not rewritten. To change one, write a new ADR and add `status: superseded by ADR-NNNN` frontmatter to the old one.

## File structure

```
/
├── GLOSSARY.md
├── docs/
│   ├── ARCHITECTURE.md
│   └── adr/
│       ├── 0001-architecture-file-and-decision-records.md
│       └── ...
└── src/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0002 (notes belong to the paper), but worth reopening because…_

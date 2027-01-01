# Keep an architecture file and ADRs

Numbered specs recorded each change, but no page described the app as it is now, and the reasons for choices were buried among behaviour and wording. `docs/ARCHITECTURE.md` now describes the current structure and is edited in place, and `docs/adr/` records why significant choices were made.

## Considered Options

- **Reference docs generated from the code**, or **the four Diátaxis kinds of docs**: too much for a project this size.

## Consequences

- The architecture file can go stale, so it holds only what rarely changes, and a change that makes it wrong fixes it in the same commit.

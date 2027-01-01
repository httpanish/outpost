# Give bots only web search and Outpost's own tools

Bots read papers and web pages, which can contain hostile instructions. So they get no files or terminal, work in an empty folder, and load no settings, hooks or tool servers from disk; anything not allowed is refused without asking.

## Consequences

- In testing, a planted hook and tool server ran with the SDK's default options but not with these.
- The user's own Claude Code setup has no effect on bots, which may surprise them.
- A feature that needs more access, such as running a paper's code, needs its own decision and isolation.

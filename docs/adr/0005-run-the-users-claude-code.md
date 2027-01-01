# Run the user's own Claude Code through the Agent SDK

Outpost is a local app for one person who already has Claude Code installed and signed in. It runs that unmodified copy through Anthropic's Agent SDK, behind one small `Engine` interface, and removes API keys from its environment so a stray key can't cause charges.

## Consequences

- **Before Outpost is shared, add API key support or get Anthropic's approval.** Anthropic doesn't let third-party products offer Claude.ai login or plan limits without approval. Its pages didn't directly address a personal local app when checked on 28 December 2026.
- Claude's session can be lost or replaced, so Outpost saves its own messages and can start a new session from recent ones.

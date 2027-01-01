# Let the server own replies and send changes over one event stream

Several bots can reply at once, and a reply can outlast the page that asked for it. The server runs each reply to the end whether or not a page is open, and each tab gets changes for all bots over one event stream.

## Consequences

- Each change to a message adds one to its revision, and a tab that misses one reloads the chat. Code that changes a live message must keep that count exact.
- The reply in memory is ahead of the database, so a forced quit can lose the last moment.

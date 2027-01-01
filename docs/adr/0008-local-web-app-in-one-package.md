# Build a local web app in one TypeScript package

Outpost has one user and one developer, and should start with one command. One npm package holds the React screen and a Hono server, run from source with `tsx`, with storage in Node's built-in SQLite.

## Consequences

- `vite` and `tsx` are runtime dependencies, because `npm start` builds and runs from source.
- Node's SQLite module was still marked experimental, so only `db.ts` imports it.
- Any website open in the browser can try to call a local server, so it binds to `127.0.0.1` and refuses requests from other sites, even though there is no login.

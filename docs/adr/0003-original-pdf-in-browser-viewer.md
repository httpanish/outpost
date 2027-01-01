# Show the original PDF in the browser's own viewer

The reader needs the original PDF as a reference copy, but arXiv's can't be framed from another site. Outpost downloads it once, serves it itself and shows it in a frame, so no PDF library is needed.

## Considered Options

- **Bundling pdf.js**: a large dependency whose worker and fonts need more holes in the content security policy.
- **Only linking to arXiv**: no reference copy beside the notes, and it needs the network each time.

## Consequences

- The page's policy allows `frame-src 'self'`. The PDF response has its own policy, `frame-ancestors 'self'`, because the browser's viewer runs its own scripts.
- Each browser draws PDFs its own way. Only Chrome was checked, and **Open in new tab** is the fallback.

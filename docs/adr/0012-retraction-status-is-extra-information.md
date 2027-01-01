# Show retraction status without blocking on it or overclaiming

OpenAlex can be down, incomplete or a day behind, and doesn't record who pulled a paper or why. So a failed check never blocks adding a paper or replying, and badges claim only what is known.

## Consequences

- "No notice found" and "Status unknown" are different badges, so a failed check never looks like good news.
- The wording is "Withdrawn or removed", never "Withdrawn by authors". Some papers are flagged only because the authors replaced them.
- Status belongs to the arXiv number, because OpenAlex doesn't track versions. It is kept out of saved messages, so old cards show the current status.

# Save papers from arXiv, found by number only

Links arrive in messages and from bots, and either could point anywhere, so Outpost takes only the arXiv number and builds the address itself. It saves the text of arXiv's web version on this computer, or only the abstract if there is no readable web version.

## Consequences

- Papers that aren't on arXiv can't be added.
- arXiv asks for no more than one request every 3 seconds, so adding several papers is slow by design.
- arXiv's terms block storing and serving most papers from a hosted service, so this works only while Outpost is local.

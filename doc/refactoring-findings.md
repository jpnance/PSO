# Refactoring Findings (Not Implemented)

The `refactor-for-humans` branch only makes changes that leave the website byte-for-byte identical (verified by `tests/verify.sh`). Anything found along the way that would change behavior or performance is recorded here instead of being fixed.

## Bugs

### `/jaguar/:season` crashes the web server for seasons without Jaguar data

`services/jaguar.js` `jaguarPage` looks up `seasons[currentSeason]` and passes it to `buildStandings` without checking that it exists. Jaguar data starts in 2012, so `/jaguar/2011`, `/jaguar/2008`, `/jaguar/abc`, or any future season throws `TypeError: Cannot read properties of undefined (reading 'owners')`.

Because the handler is `async` and Express 4 doesn't catch rejected promises, the error is unhandled and the whole Node process exits. The site comes back only because Docker restarts the container.

The snapshot crawler skips pre-2012 Jaguar seasons for this reason.

## Optimizations

### Regime and config lookups inside loops (`services/proposals.js`, `services/transaction.js`)

`getRegimeDisplayName` runs `Regime.find({})` (and, in `proposals.js`, `LeagueConfig.findById`) on every call. `viewProposal` and `listProposalsForApproval` call it once per party, pick, and cash asset, so a single proposal page makes dozens of identical queries. Loading regimes and config once per request and using `helpers/regime.js` would remove them.

### Navigation middleware runs on every request (`index.js`)

Every request, including partials and JSON endpoints, loads the league config, all franchises, and active regimes to build the bottom-bar navigation. Caching this briefly, or loading it only for full-page renders, would cut several queries per request.

## Snapshot harness coverage limits

`tests/snapshot/` renders every GET page it can reach and compares the output byte for byte. It does not cover:

- POST handlers (cuts, contracts, proposal actions, admin actions). Refactors move these between files without editing their bodies.
- Browser behavior in `public/js/`. The JSON handed to page scripts is part of the rendered HTML and is covered; what the scripts do with it is not.
- The auction WebSocket, and the templates rendered to static files by separate scripts: `auction.pug` and `auction-admin.pug` (`auction/index.js`), `simulator.pug` (`simulator/index.js`), `h2h.pug`, `history.pug`, and `jaguar.pug`'s static output (`generators/`). `simulator-table.pug` is only rendered by `POST /simulator`.
- `views/player-disambiguation.pug`, which needs two players sharing a slug.

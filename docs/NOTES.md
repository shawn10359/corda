# Notes

Use this file for experiment logs, test failures, and decisions.

- Date:
- Change:
- Command:
- Result:
- Next:

## 2026-09-14: Transaction parser form origins

- Native form submissions under `Referrer-Policy: no-referrer` send `Origin: null`.
  Reproduced with the standalone parser in Chromium: `POST /parse` returned 403.
- Use `same-origin` on every response so local form posts retain their origin
  and external requests receive no referrer. Host and origin allowlists stay strict.
- Hosted deployments must preserve the response policy and configure the exact
  browser-visible host and origin. Old pages must be reloaded after a binary update.

## 2026-09-21: Transaction parser first-version scope

- Removed current-account enrichment, off-ramp estimates, and snapshot projections
  after review. Parsing needs only the transaction bytes and the bundled IDLs.
- Optional RPC is limited to fetching a transaction by signature and displaying
  its recorded metadata. Serialized transactions never trigger account reads.
- Decoded identifiers retain exact IDL spelling for code and JSON searches.
- Restored the workspace Rust 1.89.0 pin. The parser alone uses Rust 1.95.0 because
  Topcoat 0.4 requires it; CI and packaging select the app's toolchain explicitly.

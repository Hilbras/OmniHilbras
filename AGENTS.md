# Agent instructions (OmniHilbras)

Read **`.tmp/memory/README.md`** first — it is the project memory index (overview, architecture,
conventions, current state, history, large-file targets). Update `.tmp/memory/04-state.md` when work
starts, pauses or ships.

## Standing rules

1. **Keep files small and readable** — split by concern, extract focused modules instead of growing
   large files. Refactor targets: `.tmp/memory/06-large-files.md`.
2. **Plans and timing notes live in `.tmp/plans/`** — `.tmp/` is git-ignored and never committed or
   uploaded. Never add plan/schedule/session-plan files elsewhere in the repo.
3. **`.tmp/memory/` is the durable project memory** — keep it accurate so a fresh context catches up
   by reading the index first.
4. **Rewrite, don't port** — for any behavior taken from v4 / 9router write fresh, better, faster
   code; do not copy the old implementation. (Only the frozen v4 visual markup/tokens are copied.)
5. **Every edit updates all docs and pushes to GitHub** — when code changes, update the affected docs
   (README, `docs/`, Starlight pages, CHANGELOG, version notes as needed), commit and push to
   `origin` (`https://github.com/Hilbras/OmniHilbras.git`, `main`).
6. **Check hardware before testing** — before running tests, check CPU cores and free memory
   (`nproc`, `free -h`) and plan the test run accordingly (e.g. avoid parallel heavy suites when RAM
   is tight; prefer focused loops). This machine: 4 cores (i5-5300U), 14 GB RAM.

See `.tmp/memory/03-conventions.md` for engineering conventions and `pnpm verify` gates.

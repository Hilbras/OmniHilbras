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

See `.tmp/memory/03-conventions.md` for engineering conventions and `pnpm verify` gates.

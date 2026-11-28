# Migrating to 4.10.2

4.10.2 gives the usage surface the dashboard's motion, which 4.10.0 left out. Nothing about the data, the
routes or the response changed.

## What moves now

The page already used the design system's tokens but none of its motion. It now uses the primitives every other
page does — `rise-in` and its `--i` stagger — so a section arrives as a wave instead of appearing all at once:

- the eight cards on **Overview** rise in reading order, then the volume chart and the per-key table;
- **Providers & models** brings the charts first, then the two tables, then the canvas;
- **Reliability** waves both card rows, then the failure table;
- **Requests** rises as one card.

The charts were already animated by recharts' own mount animation; this release does not wrap or replace it.

The tab strip keeps its colour transition. No new dependency was added — `rise-in` is a CSS keyframe in
`src/index.css`, `transform` and `opacity` only, so it stays on the compositor.

## Motion is still opt-in

`rise-in` lives inside `@media (prefers-reduced-motion: no-preference)`, and the in-app setting
(`.reduce-motion`) shortens every animation to 0.01 ms. Verified in a browser: with `prefers-reduced-motion:
reduce` the computed `animation-name` is `none`.

## Verifying it

Open `/dashboard/usage` and change sections: the cards should stagger by about 35 ms each, capped at twelve, and
the wave should finish inside ~650 ms. Turn on reduced motion in Settings and reload — the page should appear at
its final state with no movement.

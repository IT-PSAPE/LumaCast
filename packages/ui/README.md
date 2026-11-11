# @lumacast/ui

Shared, domain-agnostic UI primitives for every LumaCast app, built on Base UI and Tailwind v4, plus the design-token contract in `theme.css` (colours, radius/spacing scales, and shadow, z-index and motion tokens).

- Entry: `src/index.ts`; styles: `@lumacast/ui/theme.css`
- Depends on: `@lumacast/kernel`; peers `@base-ui/react`, `react`
- Used by: all six apps

Rules: use tokens, not raw hex/radius values; new exports are additive (`Button` replaces the deprecated `ReacstButton` alias); every primitive has a test under `tests/packages/ui/src` (accessibility helper: `a11y.ts`).

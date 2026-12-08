# Principal Engineer Rules

How ClipDeck stays easy for people and AI agents to work in. Source: the Grokbot principal-engineer talk, transcript in [`references/grokbot-principal-engineer-transcript.md`](references/grokbot-principal-engineer-transcript.md). These rules apply to every contributor, human or agent.

## 1. Invest from the bottom of the pyramid up

```text
        4. Prose            AGENTS.md, skills: judgment calls only
      3. Verification       pnpm smoke, pnpm e2e:upscale, browser checks, docs/feature-map.md
    2. Deterministic checks strict TypeScript, pnpm standards:check, pnpm verify, git hooks
  1. Architecture           apps/api vs apps/web vs packages/shared, typed contracts, invalid states unrepresentable
```

When a bug or an agent mistake needs correcting:

1. Make it impossible, or caught by a type, the folder layout, or a rule in [`scripts/standards/check.mjs`](../scripts/standards/check.mjs). Error messages say why the thing is banned and what to do instead.
2. Clean up every existing occurrence in the same change, so no agent copies the old pattern.
3. Write prose (here or in `AGENTS.md`) only for things that need judgment.

## 2. The codebase is the context

Agents copy what they find in source. A workaround left in `src/` becomes the pattern the next session spreads.

- Fix the root cause now. No "for now" hacks, bypassed guards, duplicated literals, dead files, or placeholder data pretending to be real.
- If something cannot be fixed in this change, encode a check so it cannot get worse, and record the open item in `docs/`. Never leave an excuse in the code.
- Deleting dead code, collapsing duplicates into `packages/shared` or `apps/web/src/lib`, and removing stale patterns pays off in every later session.

## 3. No comments in source (99%)

Comments rot, nothing enforces them, and agents use them to justify shortcuts instead of fixing them.

- No comments in `apps/*/src`, `packages/*/src` or `scripts/`: no narrative, no `TODO` / `FIXME` / `HACK`, no ticket ids, no commented-out code, no section banners. Zero comments in CSS.
- The 1% that may stay:
  - tool directives: `@ts-expect-error`, `eslint-disable`, `@vite-ignore`, `/// <reference>`, shebangs;
  - a single-line `/** ... */` contract on an exported symbol in `packages/shared/src`.
- Reasoning goes outside source: invariants per file in [`module-notes.md`](module-notes.md), architecture choices in [`decisions.md`](decisions.md).
- No redundant JSDoc tags (`@public`, `@private`, `@returns {void}`).
- `pnpm standards:strip` removes comments deterministically; `pnpm standards:check` fails on any that remain.

## 4. Ban footguns

- No explicit `any`. Use `unknown` and narrow it, or a typed interface; shared shapes live in `packages/shared`.
- Boundaries: `apps/web` never imports `apps/api`, `apps/api` never imports UI code or React, and `packages/shared` stays framework-free (types, Zod schemas, adapter interfaces).
- Feature slices in `apps/web/src/features/<name>/` should not import sibling features. What two features share moves to `apps/web/src/components` or `apps/web/src/lib`. This is a warning today because of existing imports (`queue`, `enhance`, `voice`, `library/LocalFileModal`); new code must not add more.
- Icons live in `apps/web/src/components/icons.tsx`. An inline `<svg>` elsewhere needs a `data-drawing` attribute (charts, illustrations).
- Polling (`setInterval`, `requestIdleCallback`) belongs in a hook or `lib/` module with cleanup, not inline in a component.

## 5. Docs stay outside source

Specs, research, session notes and generated reports go in `docs/`. Never put `.md` or `.txt` files inside `apps/*/src` or `packages/*/src`; the check rejects them. Do not turn a one-off bug into a sweeping markdown rule (over-rotation): fix the code or add a check.

## 6. Verification over review

- `pnpm verify` (standards, typecheck, smoke, web build) passes before work is called done. New endpoint or behaviour: add a smoke check in the same change.
- UI changes: check the screen in a real browser at about 360 px and 1280 px wide, with no console errors.
- [`feature-map.md`](feature-map.md) holds the canonical names of routes, pages, dialogs and panels. Use those names, and update the map when a route or flow changes.
- Repetitive work becomes a script: `pnpm scaffold:feature --name <kebab>` creates a feature page and registers its route.

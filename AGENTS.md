# Agent instructions

Reader is a single-user news reader: articles from many sources, ranked by a
model trained on the owner's swipes. Read `docs/ARCHITECTURE.md` before
changing structure. This file applies to every coding agent
(Claude Code, Antigravity, others).

## Commits

Small, atomic commits, open-source style: every commit should be easy to
review on its own and safe to revert on its own.

- **One logical change per commit.** Keep refactoring, renames, moves and
  formatting in their own commits, separate from changes in behaviour. A
  reviewer should never have to find a behaviour change inside a refactor.
- **Every commit builds and passes the checks**, so `git bisect` and
  `git revert` work. Tests go in the same commit as the change they cover.
- **Generated files go with their cause:** a lockfile with the dependency
  change, a migration with the schema change.
- **Messages:** an imperative subject of at most 72 characters ("Add feed
  fetcher", not "Added" or "Adds"), optionally prefixed with an area
  (`db: `, `web: `). Then a blank line and a body that says why, when it is
  not obvious from the subject.
- **Review fixes on an unmerged branch** are folded into the commit they fix
  (`git commit --fixup=<sha>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i
  --autosquash main`, which needs no editor) rather than piled on top as
  "fix review comments". Rewriting an unmerged PR branch
  is fine; never rewrite `main`.
- **Pull requests are merged without squashing** (rebase or merge commit), so
  the commits survive on `main`.

## Pull requests

- **Open every PR as a draft**, so the owner does not review or merge it
  before the conditions below hold.
- **Mark it ready for review only when all of these hold:**
  1. CI has been seen passing on the PR's latest commit.
  2. Another AI has reviewed it: a different agent or reviewer bot, such as a
     fresh subagent with no context from the author, never the author
     reviewing its own work. Post its findings on the PR as an `[AI Review]`
     comment so they are visible. Fixes that only address its findings need
     no second review; anything beyond them does.
  3. Every review finding or comment is addressed (fixed, or answered) or
     waiting on the owner's input, with a PR reply that says so.
- Until then it stays a draft, even if the work looks finished. If a ready PR
  gets red CI or new AI-review findings, convert it back to draft. The
  owner's own comments do not send it back.

## Commands

- `pnpm check`: Biome lint and format check, plus typecheck. Must pass.
- `pnpm test`: Vitest unit and integration tests. Must pass.
- `pnpm test:e2e`: Playwright, desktop and Android viewports.
- `pnpm fix`: auto-fix formatting and lint.
- `pnpm source:add feed <title> <url>` (or `lore <title> <list> <query>`, `hackernews <title>`): add a source from the CLI (including the `lore` query helper); sources can also be viewed, added, edited, and enabled/disabled in the app via `/api/sources` (behind `requireSession`).
- `pnpm db:generate`: after any change to `src/db/schema.ts`; commit the new file in `drizzle/`.
- `pnpm dev`: server on :3000 and Vite on :5173. Needs `DATABASE_URL` (see `.env.example`).

## Definition of done

1. `pnpm check` and `pnpm test` pass locally; CI is green.
2. New behaviour has a test that would fail without the change.
3. Schema changes have a generated migration. Never edit an applied migration.
4. Commits follow the rules above, and the PR says why in its description.

## Rules

- **Privacy.** The repo is public; the owner's data is not. Never commit
  subscriptions, OPML files, articles, swipes, `.env` files, database dumps or
  real fixtures. Test data is synthetic. Secrets live in Fly and GitHub secrets.
- **Private by default.** Every `/api/*` route is behind the session guard
  (`requireSession` in `src/server/auth.ts`). Never add a route that reads or
  writes sources, articles or feedback to its public exceptions.
- **Validate at boundaries.** Every request body, query string, env var and
  fetched payload is parsed with Zod (or `requireEnv`) before use.
- **Feedback is append-only.** `feedback_events` is training data: insert, never update or delete.
  Rated articles are never hard-deleted (the database refuses): disable the source or
  strip `content_html` instead.
- **Stored articles follow the code.** When a change makes sources read better, raise
  `READER_VERSION` in `src/server/fetchers/store.ts` and note why there; never write a
  separate fix for articles that are already stored.
- **Gesture meaning lives in one place:** `src/shared/feedback.ts`.
- **Imports** use explicit `.ts`/`.tsx` extensions; the build rewrites them.
- **No new dependency** without saying in the PR why the standard library or an
  existing dependency is not enough.
- No `any`, no non-null `!`, no disabled lint rules, no skipped tests to get green.
- Keep it small: no abstractions for a second case that does not exist yet.

## Layout

- `src/server/`: Hono API (Node). `app.ts` builds the app, `main.ts` starts it.
- `src/server/fetchers/`: reading sources (feeds, Hacker News) into `articles`.
- `src/server/explore/`: finding sites the owner does not follow yet, for Explore.
- `src/web/`: React PWA (Vite, Tailwind).
- `src/shared/`: code used by both; no Node or DOM APIs.
- `src/db/`: Drizzle schema, client and migration runner.
- `drizzle/`: generated SQL migrations.
- `e2e/`: Playwright tests.

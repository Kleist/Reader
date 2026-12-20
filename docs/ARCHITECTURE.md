# Architecture and decisions

## Product

A personal, Google Reader–style news reader. One user, the owner. Articles come
from many sources and are shown one at a time, best first. The reading view is
the triage view: every gesture is a training signal.

| Gesture           | Meaning                            |
| ----------------- | ---------------------------------- |
| Swipe right       | Like, and save for later           |
| Swipe left        | Don't like; removed from the queue |
| Pull past the end | Mark read, and like                |

Reaching the end of an article is not enough to mark it read: you keep
pulling past it (finger, wheel or keys) until a meter fills, so a fling
or a long scroll can't rate an article by accident.

The mapping lives in `src/shared/feedback.ts`.

## Shape

- **Installable web app (PWA)**, mobile-first, with keyboard shortcuts on
  desktop. No native app: changes reach the phone on deploy, with no APK loop.
- **TypeScript everywhere.** Vite + React + Tailwind in the browser, Hono on
  Node for the API, Drizzle for Postgres, Zod at every boundary.
- **One Fly app** (`fly.toml`) serves the API and the built web app. Feed
  fetching runs on a schedule inside the same process, so the machine is
  kept running rather than stopped when idle.
- **Neon Postgres** with the `pgvector` extension, in its own Neon project,
  separate from any other app. Region next to the Fly region (Frankfurt).

## Sources

Most sources are RSS or Atom, handled by one generic feed fetcher:

- DR: section RSS feeds.
- Blogs: their feeds.
- LKML and other kernel lists: targeted `lore.kernel.org` Atom feeds (a
  subsystem list or a search query), not the full firehose of over 1,000
  messages a day. `pnpm source:add lore <title> <list> <query>` builds the
  search feed URL from a list name and a public-inbox query (`s:` subject,
  `dfn:` file touched by a patch, `f:` sender, `AND`/`OR`/`NOT`); the source
  is then an ordinary feed. Which lists and queries the owner follows is
  private, like every other subscription, and lives only in the database.

Hacker News has its own fetcher (official API): the top 30 stories, keyed by
item id.

The fetchers live in `src/server/fetchers/`. A scheduler inside the server
process fetches every enabled source, one at a time, every
`FETCH_INTERVAL_MINUTES` (default 20) after the previous run ends, so runs
never overlap and Neon can suspend in between. A failing source is logged with
its id and skipped; only a successful fetch updates `last_fetched_at`.
Re-fetching inserts only new articles (unique on source and external id) and
never changes stored ones, so read state survives. Every request sends a
descriptive `User-Agent`: lore.kernel.org refuses requests without one. Feeds
are fetched with a conditional GET (the last `ETag` and `Last-Modified` are kept
on the source), so an unchanged feed costs a 304 and no parsing.

Sources are added from the command line with `pnpm source:add` (in production,
`node dist/server/db/add-source.js` over `fly ssh console`), not through the web
API, so subscriptions never pass through an endpoint before login exists.

## Ranking

1. Every gesture is stored in `feedback_events`, append-only, from day one.
2. Each article gets an embedding from a paid API, using a model that handles
   both Danish and English. Stored in Postgres with `pgvector`.
3. A small model (logistic regression) is trained on the swipes, with the
   embedding plus simple features (source, author, keywords) as input. The
   queue is ordered by its score.

Embeddings come from Voyage AI's `voyage-4-lite` (multilingual, 1024
dimensions, 200M free tokens, then $0.02 per million), called with `fetch`
in `src/server/embeddings/`. The text embedded is the title, source, author
and the first 4,000 characters of the article's text. Right after each fetch
run, the scheduler embeds articles that have none yet, newest first, up to
640 per run, so a slow run (at worst ten one-minute timeouts) pushes the
next fetch back rather than overlapping it. An article Voyage refuses is
logged by id and skipped until the server restarts, so it can't block the
rest. The key is the `VOYAGE_API_KEY` Fly secret; without it nothing is
embedded. Article text is sent to Voyage, so it sees what the owner
subscribes to, not what they swipe; the account opts out of training on it
(SETUP.md).

## Privacy

The code is public; the owner's data is not.

- Subscriptions, articles and feedback exist only in the database.
- Secrets exist only as Fly and GitHub secrets.
- Tests and previews use synthetic data, never a copy of production.
- Single user: login with GitHub (OAuth web flow), allowlisted to the
  owner's numeric GitHub user id, `ALLOWED_GITHUB_USER_ID`. The id, unlike
  the login, survives a rename and can't be re-registered by someone else.
  The session is a signed,
  HttpOnly cookie that expires after 30 days; there is no sessions table.
- Every `/api/*` route needs a session, except `/api/health` and the login
  flow under `/api/auth/*`. The guard is in `src/server/app.ts`, so a new
  endpoint is private unless it is deliberately listed there.

## Workflow

- Every change is a pull request. CI runs lint, typecheck, a schema-drift check,
  migrations on a fresh Postgres, unit tests and Playwright (desktop and
  Android viewports). The owner merges.
- Merging to `main` deploys to Fly once CI passes; migrations run as Fly's
  release command.
- Each PR from this repository deploys to one shared staging app
  (`fly.staging.toml`) on a Neon `staging` branch, reset to production's data
  before every deploy. Data is copied inside Neon, never through GitHub, and
  the staging app has the same single-account GitHub login.

# Architecture and decisions

## Product

A personal, Google Reader–style news reader. One user, the owner. Articles come
from many sources and are listed best first; an opened article is the triage
view, where every gesture is a training signal and moves on to the next one.
Rows in a list can be swiped too. The view and the open article live in the
browser history, so Back returns from an article to its list, and from one
menu view to the one before.

Every list but Explore can be narrowed to one source. The server filters (`?source=<id>`),
because the queue and history responses are capped. Each view keeps its own
filter until the app is reloaded. The picker shows how many articles each
source has in that list, in full (`GET /api/source-counts?list=<list>`); in the
queue, a mailing-list thread counts once, and so does a story: once for each
source in it, but only once in the total.

| Gesture           | Meaning                            |
| ----------------- | ---------------------------------- |
| Swipe right       | Like, and save for later           |
| Swipe left        | Don't like; removed from the queue |
| Pull past the end | Mark read, and like                |
| Love it           | Mark read, and like: the very best |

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

- DR: section RSS feeds, `https://www.dr.dk/nyheder/service/feeds/<section>`:
  `indland`, `udland`, `politik`, `penge`, `viden`, `kultur`, `sporten` and
  others. `allenyheder`, despite its name, is only the short news.
- Blogs: their feeds.
- LKML and other kernel lists: targeted `lore.kernel.org` Atom feeds (a
  subsystem list or a search query), not the full firehose of over 1,000
  messages a day. `pnpm source:add lore <title> <list> <query>` builds the
  search feed URL from a list name and a public-inbox query (`s:` subject,
  `dfn:` file touched by a patch, `f:` sender, `AND`/`OR`/`NOT`); the source
  is then an ordinary feed. Atom `thr:in-reply-to` refs are stored on `articles`
  so a thread is one card: a patch series with its cover letter and all replies
  (a new version of the series is its own card), with previously read messages and quoted replies collapsed by
  default and unified diffs syntax-highlighted. Which lists and queries the
  owner follows is private, like every other subscription, and lives only in
  the database.

When a feed gives only a headline, or a teaser of plain text up to 300
characters, the linked page is fetched once and its article extracted, as for
Hacker News below. The teaser stays, above the page's text unless that repeats
it. At most the 100 newest such articles in a run get their page's text; the
rest of a longer feed keeps only the teaser. A Lemmy post about an article
elsewhere is treated the same: it links to that article, whose text goes below
who sent the post, a link to the comments and whatever the sender wrote.

Hacker News has its own fetcher (official API): the top 30 stories, keyed by
item id. For link stories without inline text, it also fetches the linked page
and extracts the article HTML with Readability, or embeds web-renderable image
links inline (skipping stories already stored).

The fetchers live in `src/server/fetchers/`. A scheduler inside the server
process fetches every enabled source, one at a time, every
`FETCH_INTERVAL_MINUTES` (default 20) after the previous run ends, so runs
never overlap and Neon can suspend in between. A failing source is logged with
its id and skipped; only a successful fetch updates `last_fetched_at`.
What the server logs (fetching, embedding, ranking) also stays in memory, the
latest 1,000 lines, for the app's Logs view (`GET /api/logs`); it starts over
on restart, and Fly's logs keep everything.
Re-fetching inserts only new articles (unique on source and external id) and
leaves stored ones alone, so read state survives. Every request sends a
descriptive `User-Agent`: lore.kernel.org refuses requests without one. Feeds
are fetched with a conditional GET (the last `ETag` and `Last-Modified` are kept
on the source), so an unchanged feed costs a 304 and no parsing.

The code that reads sources has a version, `READER_VERSION` in `store.ts`, and
each article records the one that read it. Raise it with every change that
makes articles come out better. On its next fetch each source then brings its
older articles up to date, once: the feed is fetched in full rather than with a
conditional GET, and what it lists is read as if new and updated in place. An
article that has left the feed can't be read from it again, but if only a
teaser was stored its linked page is still read, up to 100 pages a run per
feed. A page that fails is not tried again until the next version. Hacker News
stories are updated only while they are among the top 30.

Ratings, read and read-later state are never touched. A full text is not
replaced by a teaser, nor at all once the article is read, rated or saved,
since its page may have become a cookie wall; an unread one takes that risk.
Content stripped from a read article stays stripped. An updated article is
embedded again; if it was rated, the model learns from that the next time it
trains.

Sources can be viewed, added, edited, and enabled/disabled in the app via
`/api/sources` behind GitHub login (there is no hard-delete, so rated articles
survive). They can also be added from the command line with `pnpm source:add`
(in production, `node dist/server/db/add-source.js` over `fly ssh console`),
including the `lore` helper for building search-feed URLs.

## Ranking

1. Every gesture is stored in `feedback_events`, append-only, from day one.
   Undo is an event too: it cancels the article's rating, and training uses
   each article's latest event.
2. Each article gets an embedding from a paid API, using a model that handles
   both Danish and English. Stored in Postgres with `pgvector`.
3. A small model (logistic regression) is trained on the swipes, with the
   embedding plus a learned offset per source as input. The queue is ordered
   by its score.

The model (`src/server/ranking/`) is retrained from scratch at the end of a
scheduled run when it is out of date (new swipes, rated articles that got
their embedding since, or a new embedding model), once at least 5 likes and
5 dislikes have embeddings. Each article counts once, labelled by its latest
gesture, and only the 2,000 most recent ratings are used. Likes and dislikes
are weighted to count equally, however lopsided the swipes. Training takes
about 1.3 s for 2,000 examples and yields to the event loop between epochs,
so the server keeps answering. Models are stored in `preference_models`
with the embedding model they were trained on; the newest row is used,
older rows are kept to compare or roll back.

`GET /api/queue` orders unrated articles by score minus an age penalty, both
in log-odds. The score is clamped to ±4 (`SCORE_LIMIT`), then
`RECENCY_WEIGHT` × ln(1 + age in days) is subtracted: a day costs 0.7, a
month 3.4, so even a strong like goes stale within about two months. The
score is computed in Postgres: pgvector's inner product of the embedding and
the weights, plus bias and source offset. Before the first model, and for
articles not embedded yet or embedded by another embedding model, the score
is 0, so the queue is newest first. A new swipe affects the order after the
next scheduled run, at most `FETCH_INTERVAL_MINUTES` later.

`GET /api/quality` measures the model for the Match quality view
(`src/server/ranking/quality.ts`). Each rated card is scored by the model that
was in use when it was rated, found among the stored ones, so no model is
judged on ratings it learned from. The main number is how often a liked card
scored above a disliked one (50% is chance), over the 2,000 most recently rated
articles, then for every 100 cards to show the trend. A swipe on a
story or thread counts once. It only says something about cards the owner rated, which are mostly
those ranked high.

Embeddings come from Voyage AI's `voyage-4-lite` (multilingual, 1024
dimensions, 200M free tokens, then $0.02 per million), called with `fetch`
in `src/server/embeddings/`. The text embedded is the title, source, author
and the first 4,000 characters of the article's text. Right after each fetch
run, the scheduler embeds articles that have none yet, newest first, up to
640 per run, so a slow run (at worst ten one-minute timeouts) pushes the
next fetch back rather than overlapping it. An article whose
stored text changes is embedded again, and scored by its old embedding until
then. An article Voyage refuses is
logged by id and skipped until the server restarts, so it can't block the
rest. The key is the `VOYAGE_API_KEY` Fly secret; without it nothing is
embedded. Article text is sent to Voyage, so it sees what the owner
subscribes to and what Explore found, not what they swipe; the account opts out of training on it
(SETUP.md).

## Stories

Several sources often report the same news. After embedding, each scheduled run
puts the new articles in stories (`src/server/stories.ts`, `articles.story_id`):

1. Two articles from different sources that link to the same page, whatever the
   tracking parameters, are one story. This needs no embeddings.
2. Otherwise an article joins the story whose articles from at most three days
   before or after it are most like it, if they are alike enough on average:
   a cosine similarity of 0.72 for articles on different sites and 0.84 on the
   same site, whose articles resemble each other anyway. Averaging keeps a chain
   of loosely related articles from becoming one story, while a story that keeps
   developing can last longer than three days.

The two numbers come from comparing a day of DR and BBC news embedded with
`voyage-4-lite`; another embedding model needs others. Two sites in the same
language were not measured: 0.72 could prove too low for them.

In the queue a story is one card: its best-ranked unrated article, with the
others folded up under its heading: all unrated ones, and the latest few rated
ones. Their text is loaded when unfolded. A gesture rates every unrated article on the
card alike, but only the one shown is saved for later or loved
(`gestureForRestOfStory`). An article that comes later gets a card that says it
is more on a story already read, saved or skipped, with the earlier ones on it.
Whether it brings anything new is for the owner to judge.

A story is set once and not revised, so changing the threshold only affects
new articles. Mailing lists are left out, as their threads have cards of their
own, and so is Explore.

## Explore

The ranking only sorts what the owner already follows, so Explore shows posts
from sites they don't, in a list that works like the queue. At the end of each
scheduled run, `src/server/explore/` tops up to five sites of each kind that
have unrated posts:

- **Random:** a blind pick from Kagi Small Web, a public directory of about
  47,000 personal sites. It ignores the owner's ratings on purpose: this is
  the way out of the bubble.
- **Lemmy:** blind picks from the 500 busiest communities on Lemmy, an open
  Reddit-like network, as listed by lemmy.world. Reddit itself closed its feeds
  and API in 2026. A community is followed through its own server's feed.
- **Liked:** sites that liked articles link to, most linked first. Only their
  front page is visited, since opening the link itself could do something,
  such as unsubscribe the owner.
- **Hacker News:** sites behind fetched stories, liked ones first, then those
  that turn up most.

Each candidate is visited to find a feed (`<link rel="alternate">` on the page
or the site's front page) with a post in the last year. At most five sites of
each kind are visited per run, behind the same private-host guard as linked
articles, and no new one is started after two minutes. Followed feeds are
fetched behind that guard too, as their sites were not chosen by hand.

A usable feed becomes a source with `followed` false and its three newest posts
as ordinary articles, so rating, undo, embedding and ranking work as for any
other. Such a source is not listed among the sources and gets no new posts. It
is only fetched again, in one attempt, to bring its posts up to date when
`READER_VERSION` is raised. Liking one of its posts sets `followed`, which makes
it an ordinary source; undoing that like takes it back. The kinds take turns in
the list, so what resembles past likes does not push the random picks down. Once
every post of a site is rated without a like, the site makes room for another.
`explored_sites` holds one row per site visited, so none comes up twice; one
without a usable feed is tried again after a week.

## Privacy

The code is public; the owner's data is not.

- Subscriptions, explored sites, articles and feedback exist only in the database.
- Secrets exist only as Fly and GitHub secrets.
- Tests use synthetic data, never a copy of production. PR previews run on a
  copy of production made inside Neon, behind the same login (see Workflow).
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
  the staging app has the same single-account GitHub login. From the reset
  until the new version is up, the old version serves only a "Deploying new
  preview" page (`src/server/deploying.ts`), never the database, whose schema
  may not match it.

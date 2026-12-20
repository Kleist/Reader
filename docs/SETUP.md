# Setup

One-time setup of the production app: a Neon database, a Fly app, GitHub login,
and automatic deploys. Run every block **in one terminal session, in order**,
from a fresh clone. Later blocks reuse shell variables set by earlier ones.

Until step 5, merging pull requests deploys nothing: the deploy workflow skips
itself while the `FLY_API_TOKEN` GitHub secret is missing.

## 0. Tools and clone

Needs Node 22, `git`, [`gh`](https://cli.github.com) and
[`flyctl`](https://fly.io/docs/flyctl/install/), all logged in:

```sh
gh auth login
fly auth login
```

```sh
git clone https://github.com/Kleist/Reader && cd Reader
corepack enable && pnpm install
APP=kleist-reader            # must match `app` in fly.toml
REPO=Kleist/Reader
```

## 1. Database (Neon)

Creates a separate Neon project in Frankfurt, next to the Fly region. It opens
a browser to log in the first time.

```sh
npx neonctl auth
npx neonctl projects create --name reader --region-id aws-eu-central-1 --set-context
export DATABASE_URL="$(npx neonctl connection-string)"
echo "$DATABASE_URL" | sed -E 's/:[^:@]*@/:***@/'   # check: postgresql://neondb_owner:***@...neon.tech/neondb?sslmode=require...
```

## 2. Fly app

```sh
fly apps create "$APP" --org personal
fly secrets set --stage --app "$APP" \
  DATABASE_URL="$DATABASE_URL" \
  SESSION_SECRET="$(openssl rand -base64 32)" \
  ALLOWED_GITHUB_USER_ID="$(gh api user --jq .id)"
```

If the name is taken, pick another, change `app` in `fly.toml` (in a PR) and
use the new name everywhere below.

## 3. GitHub login (OAuth app)

GitHub has no command for this, so use the form:
<https://github.com/settings/applications/new>

| Field                      | Value                                             |
| -------------------------- | ------------------------------------------------- |
| Application name           | `Reader`                                          |
| Homepage URL               | `https://kleist-reader.fly.dev`                   |
| Authorization callback URL | `https://kleist-reader.fly.dev/api/auth/callback` |

Click **Register application**, then **Generate a new client secret**. Paste
both when asked (the secret is not shown or saved in your shell history):

```sh
read -r -p "Client ID: " GITHUB_CLIENT_ID
read -r -s -p "Client secret: " GITHUB_CLIENT_SECRET; echo
fly secrets set --stage --app "$APP" \
  GITHUB_CLIENT_ID="$GITHUB_CLIENT_ID" GITHUB_CLIENT_SECRET="$GITHUB_CLIENT_SECRET"
```

Check that all five secrets are there:

```sh
fly secrets list --app "$APP"
# DATABASE_URL, SESSION_SECRET, ALLOWED_GITHUB_USER_ID, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
```

## 4. Subscriptions

Sources live only in the database, never in this repository. Add them from
your clone; the command connects with `DATABASE_URL`:

```sh
pnpm db:migrate
pnpm source:add hackernews "Hacker News"
pnpm source:add feed "Rust Blog" https://blog.rust-lang.org/feed.xml
# A mailing-list search on lore.kernel.org: list name, search terms, and x=A for Atom.
pnpm source:add feed "linux-media: uvcvideo" 'https://lore.kernel.org/linux-media/?q=s:uvcvideo&x=A'
```

`pnpm db:migrate` runs again on every deploy; running it here first is what
lets you add sources before the first deploy.

## 5. Turn on deploys

This lets GitHub Actions deploy, and is the switch that makes merges to `main`
go live:

```sh
fly tokens create deploy --app "$APP" | gh secret set FLY_API_TOKEN --repo "$REPO"
```

Deploy now instead of waiting for the next merge, and follow it:

```sh
gh workflow run deploy.yml --repo "$REPO"
sleep 5
gh run watch --repo "$REPO" "$(gh run list --repo "$REPO" --workflow deploy.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

## 6. Check it works

```sh
curl -fsS "https://$APP.fly.dev/api/health"     # {"ok":true}
fly status --app "$APP"                          # exactly one machine, started
fly logs --app "$APP" --no-tail | grep -i fetch  # a fetch run with your sources
```

Open <https://kleist-reader.fly.dev> on the phone, sign in with GitHub, then
use the browser menu's **Install app** / **Add to Home screen**.

## Article embeddings (Voyage AI)

Ranking needs an embedding of every article, from Voyage AI. Without the key
Reader still works, newest first, and logs `VOYAGE_API_KEY is not set`.

1. Sign up at <https://dashboard.voyageai.com>, add a payment method, and
   create an API key. The first 200M tokens of `voyage-4-lite` are free, but
   accounts without a payment method get rate limits too low for a batch.
2. Turn off data collection for model training in the organization's
   settings before sending anything. Voyage's terms let it use API inputs to
   improve its models unless you opt out, and the inputs are your articles.
   Voyage is now part of MongoDB; their page [Manage data collection for
Voyage AI model training](https://www.mongodb.com/docs/atlas/tutorial/manage-organization-settings/#manage-data-collection-for-voyage-ai-model-training)
   has the current steps.
3. Set the key as a secret; this restarts the app:

```sh
read -r -s -p "Voyage API key: " VOYAGE_API_KEY; echo
fly secrets set --app "$APP" VOYAGE_API_KEY="$VOYAGE_API_KEY"
fly logs --app "$APP" --no-tail | grep embed   # "embed: N articles embedded" after the next fetch
```

Each run embeds up to 640 articles, so a large backlog takes a few runs.

## Local development (optional)

A separate Neon branch keeps development data away from production, and a
second OAuth app points GitHub back at localhost. From the clone, in a new
terminal (an exported production `DATABASE_URL` would take precedence over
`.env`):

```sh
unset DATABASE_URL
npx neonctl branches create --name dev
DEV_DATABASE_URL="$(npx neonctl connection-string dev)"
```

Register a second OAuth app at <https://github.com/settings/applications/new>
with homepage `http://localhost:5173` and callback
`http://localhost:5173/api/auth/callback`, then:

```sh
read -r -p "Dev client ID: " DEV_CLIENT_ID
read -r -s -p "Dev client secret: " DEV_CLIENT_SECRET; echo
cat > .env <<EOF
DATABASE_URL=$DEV_DATABASE_URL
GITHUB_CLIENT_ID=$DEV_CLIENT_ID
GITHUB_CLIENT_SECRET=$DEV_CLIENT_SECRET
SESSION_SECRET=$(openssl rand -base64 32)
ALLOWED_GITHUB_USER_ID=$(gh api user --jq .id)
EOF
pnpm db:migrate && pnpm dev    # http://localhost:5173
```

`.env` is ignored by git.

## Troubleshooting

- **Deploy fails at the release step:** the migration could not reach the
  database. Check that step 1 printed a `...neon.tech/neondb?sslmode=require...`
  URL, and set `DATABASE_URL` again with `fly secrets set`.
- **Health check fails right after deploy:** a secret is missing; the server
  refuses to start without the auth settings. `fly logs --app "$APP"` names it.
- **"This GitHub account is not allowed":** `ALLOWED_GITHUB_USER_ID` is not
  your account's numeric id. Set it again with
  `fly secrets set --app "$APP" ALLOWED_GITHUB_USER_ID="$(gh api user --jq .id)"`.
- **Two machines in `fly status`:** run `fly scale count 1 --app "$APP" --yes`.
  Two machines would fetch every source twice.

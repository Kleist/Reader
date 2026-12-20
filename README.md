# Reader

A personal news reader in the spirit of Google Reader. Pulls from RSS/Atom
feeds, Hacker News and mailing lists, and learns what to show first from
swipes.

Developed in public; the owner's data is not part of this repository. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and
[AGENTS.md](AGENTS.md) for how to work on it.

## Setup

[docs/SETUP.md](docs/SETUP.md) walks through the one-time production setup
(Neon, Fly, GitHub login, deploys) with copy-pastable commands.

## Development

Requires Node 22, pnpm (via `corepack enable`) and a Postgres with `pgvector`.

```sh
cp .env.example .env   # point DATABASE_URL at your Postgres, fill in the GitHub settings
pnpm install
pnpm db:migrate
pnpm dev               # http://localhost:5173
```

Signing in needs a GitHub OAuth app of your own for development
(GitHub → Settings → Developer settings → OAuth Apps → New OAuth App) with
the callback URL `http://localhost:5173/api/auth/callback`. Put its client
id and secret, a random `SESSION_SECRET` (`openssl rand -base64 32`) and
your numeric GitHub user id (`gh api user --jq .id`) in `.env`. Only that
account can sign in.

## License

MIT

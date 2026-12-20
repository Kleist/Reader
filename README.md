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
cp .env.example .env   # point DATABASE_URL at your Postgres
pnpm install
pnpm db:migrate
pnpm dev               # http://localhost:5173
```

## License

MIT

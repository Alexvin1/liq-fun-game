# liq.fun

A real-time PvP perpetual futures trading game. Players take long or short positions on the same $PUMP price feed and compete for standings across tournament rounds. The relay settles positions and scores the match.

[Play liq.fun](https://liq.fun/)

## Run locally

Use Node.js 24 and npm. Install the locked dependencies and point the browser at your local relay.

```sh
npm ci
cp .env.example .env
npm run relay
```

In a second terminal, start the client.

```sh
npm run dev
```

Open the local URL printed by Vite. Live prices require internet access. The relay creates a local SQLite database on first start. Wallet sign-in requires your own Supabase project and its public client configuration. If you configure sign-in in `.env`, start the relay with `node --env-file=.env --experimental-strip-types server/relay.ts` so that it receives the matching configuration.

## Verify

```sh
npm test
npm run build
```

The build type-checks the project and writes the production client to `dist/`. Recorded price fixtures in `data/` are used by the replay tests.

## Project layout

- `src/engine/` contains the trading engine and risk calculations.
- `src/ui/`, `src/audio/` and `src/feed/` contain the client, sound and price feeds.
- `server/` contains the relay, tournament engine and persistence.
- `functions/` contains the web routes for the blog, sitemap and shared cards.
- `tests/` and `scripts/` contain the test suite and development tools.

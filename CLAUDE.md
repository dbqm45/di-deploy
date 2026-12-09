# CLAUDE.md

di-deploy runs Delivery Intelligence Suite on one machine (README.md, in Polish). It holds configuration and scripts,
not application code: each product keeps its code, image and own deploy files in its own repository.

- Never commit a secret: `.env`, `env/`, `backups/` and `agent-keys/` stay ignored; `env.example/` holds templates
  with empty secret values (tests/compose.test.js fails on a filled one).
- Only Caddy publishes ports. Every Caddyfile rule is a `handle` block (Caddy runs `handle` before `respond`); the
  Keycloak admin console and the master realm are never public.
- Each app reads only its own `env/<app>.env`; ShipScope's private sealing key only in `env/shipscope-worker.env`.
  ShipScope's database role never bypasses Row-Level Security.
- Scripts are POSIX `sh` with `set -eu`, run from the repo root, and never replace a value already set
  (`scripts/lib.sh`); the one exception is `scripts/deploy.sh`, which sets `*_TAG` (versions, never secrets) from
  `env.example/root.env`. Its SSH key runs only that script (forced command); it takes nothing but a sha on `main`.
- A change that a product's own deploy files also make (its Dockerfile, its env variables) goes to that product's
  repository first; this repo follows it.
- Before committing: `npm test` (Node 20+, no dependencies); CI also checks `docker compose config` with the
  templates. A change to compose or the Caddyfile is rehearsed on a local Docker before a server (README.md).
- Commits and pull request titles: Conventional Commits in English, imperative, no trailing period, at most 72
  characters. Work on a branch, pull request to `main`. No AI attribution lines in commits or pull requests.

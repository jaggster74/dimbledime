# Run Dimbledime on your own server

For people who already know Docker. New to this? Use [the step-by-step install](install.md) instead.

## Start it

You need Docker with Compose.

```sh
cp .env.example .env      # set your time zone
docker compose up -d
docker compose logs dimbledime   # shows the first-time setup code
```

The image is `ghcr.io/jaggster74/dimbledime`, for 64-bit Intel, AMD and ARM computers. To build it from the source instead, add `--build`.

Open `http://YOUR-SERVER:8420`, enter the setup code and create the first parent account. Then add your children in Settings.

Without a `SETUP_CODE`, the code changes each time the app restarts. It stops working once a parent account exists.

## Settings

Everything is set with environment variables, listed in [`.env.example`](../.env.example). `GET /health` returns `{"ok":true}` when the app and its database are working, for use by monitoring.

## HTTPS, reverse proxies and tunnels

Over plain HTTP, passwords and PINs cross your network unencrypted, and phones can't install the app. Put it behind Tailscale Serve, Caddy, Traefik, Cloudflare Tunnel or similar, and set `PUBLIC_URL` to the `https://` address. Cookies are then always marked Secure, so signing in over plain HTTP stops working.

Without `PUBLIC_URL`, the app relies on the proxy to pass the original `Host` header and set `X-Forwarded-Proto`.

If the address can be reached from the internet, put another sign-in in front of it, such as Cloudflare Access. A stranger's wrong guesses can lock an account to new browsers for up to a day, though browsers that have signed in before keep working.

### Cloudflare Tunnel

`compose.cloudflare.yml` runs a separate tunnel just for this app. No port is opened on the server.

**Set up Cloudflare Access before the tunnel's address goes live.** Without it, the sign-in page is open to the whole internet.

1. In Cloudflare Zero Trust, create an Access application for the address you'll use, with a policy that allows only your family's email addresses. A long session, up to a month, means fewer sign-ins on children's devices.
2. Create a tunnel and give it that address, pointing to `http://dimbledime:8420`. In the tunnel's settings for that address, turn on **Protect with Access** and choose the application from step 1. The tunnel then refuses visitors who haven't passed Access, even if the Access application is later removed or set up wrong.
3. In `.env`, set `PUBLIC_URL`, `CLOUDFLARED_IMAGE` and `TUNNEL_TOKEN`, and uncomment `COMPOSE_FILE`. Then run `docker compose up -d`.
4. Open the address in a private window. You should see Cloudflare's sign-in, not the app's. Then run `docker compose ps` and check that no port is published for `dimbledime`. If one is, `COMPOSE_FILE` is still commented out.

Each person signs in to Access first, then to the app. When the Access sign-in expires, the app reloads to show it again, or offers a **Sign in again** button if something is typed in. Don't exempt `/health` from Access, because the app uses it to notice this. Cloudflare can see the traffic that passes through its tunnel.

### AI assistants

A parent can connect assistants that speak the Model Context Protocol. The endpoint is `/mcp`, with OAuth 2.1 (PKCE and dynamic client registration) or a key as a bearer token. The addresses answer 404 until a parent turns this on. Behind an extra sign-in such as Cloudflare Access, six addresses have to be let through. See [Connect an AI assistant](assistants.md#let-assistants-through-cloudflare).

## Backups

Everything is in one SQLite file, `/data/dimbledime.db`. The app also writes a consistent copy to `/data/snapshots` once a day and keeps seven. Those are on the same disk, so keep one somewhere else too: a parent can download a full backup in **Settings > Downloads and backup**. Both kinds leave out signed-in devices, so everyone signs in again after a restore. A copy of `dimbledime.db` made by other backup software still has them. The spreadsheet there is the history as CSV.

To restore, stop the app, move `dimbledime.db`, `dimbledime.db-wal` and `dimbledime.db-shm` out of the data folder, copy a snapshot or a downloaded backup in as `dimbledime.db`, make sure user 1000 owns it, and start the app.

## Forgotten password

```sh
docker compose exec dimbledime node src/reset-password.js USERNAME
```

This also clears a sign-in lock. A parent can do the same for a child by setting a new PIN in Settings.

## Sign-in protection

- Five wrong tries lock an account for 15 minutes, then 1, 4 and 24 hours. Locks survive a restart.
- Browsers that have signed in to an account before are counted separately.
- Each address gets 20 sign-in tries a minute from unknown browsers. Behind a proxy, set `CLIENT_IP_HEADER`, or every visitor shares one address and one of them can block sign-in from new browsers.
- Unknown browsers' passwords are checked one at a time, in their own short line. A flood from many addresses at once can still hold up new browsers, which is another reason to put a sign-in in front of a public address.
- PINs need at least 6 characters and can't be repeated or counting digits.

## How the money works

- Amounts are whole cents. A balance is always the sum of the child's ledger entries.
- Ledger entries can't be edited or deleted. Undo adds an opposite entry.
- Allowances arrive at the start of the chosen day. Interest is paid on the 1st, on each jar's balance at that moment. Each jar has its own rate.
- If the server was off, missed payments are added once when it starts, dated on the day they were due.
- No jar can go below zero, except Spend when a parent allows it, up to a limit for each child. Imports follow the same rule. Interest on money owed can take it a little past the limit.
- Interest on money owed is charged on the 1st, before a monthly allowance.

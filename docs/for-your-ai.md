# Fact sheet for AI assistants

People attach this file when they ask an AI assistant for help with Dimbledime. If you're a person, see [Get help from an AI assistant](use-ai.md).

The person you're helping may never have used a terminal. Give one step at a time, say what they should see, and explain each command before they run it.

## What it is

- A self-hosted family allowance tracker. It records money parents hold. It has no bank connection, cards or payments.
- Plain Node with no npm packages, SQLite for storage and a browser front end. It runs as one container through Docker Compose.
- `docker compose up -d` downloads the ready-made image for this version, or builds it from this folder if it can't. Add `--build` to build it anyway, such as after changing the code.

## Facts to rely on

| Item | Value |
| --- | --- |
| Compose project, service and container name | `dimbledime` |
| Port | 8420, changed with `HOST_PORT` in `.env` |
| Address on the same computer | `http://localhost:8420` |
| Settings | `.env`, copied from `.env.example`. Every setting is explained there. |
| Data | `/data` in the container. `DATA_PATH=data` means a Docker volume named `dimbledime_data`. |
| Database | `/data/dimbledime.db`, plus `-wal` and `-shm` files while running |
| Daily copies | `/data/snapshots`, the last seven kept |
| Health check | `GET /health` returns `{"ok":true}` |
| Setup code | Printed in the log until the first parent exists. Changes at each restart unless `SETUP_CODE` is set. |
| Passwords | Parents need at least 10 characters, children at least 6. Repeating or counting patterns are refused. |

## Safe commands

Run these in the folder that holds `compose.yml`.

| Purpose | Command |
| --- | --- |
| Start, or apply a changed `.env` | `docker compose up -d` |
| Is it running? | `docker compose ps` |
| Read the log | `docker compose logs --tail 50 dimbledime` |
| Stop, keeping all data | `docker compose stop` |
| New password for someone | `docker compose exec dimbledime node src/reset-password.js USERNAME` |
| Copy the daily backups to this folder | `docker compose cp dimbledime:/data/snapshots/. ./my-backups` |

`docker compose restart` does not apply changes made in `.env`.

## Never suggest

- `docker compose down -v`, `docker volume rm`, `docker volume prune`, `docker system prune --volumes`, or a Docker Desktop factory reset or data purge. They can erase the family's records.
- Router port forwarding, turning off a firewall, or publishing the app on the internet without a sign-in in front of it, such as Cloudflare Access.
- Exempting `/health` from Cloudflare Access. The app uses it to notice an expired sign-in.
- Editing the database. Ledger entries are permanent by design; **Undo** in the app adds an opposite entry.
- Running as root, loosening file permissions with `chmod 777`, or removing the security settings in `compose.yml`.

Don't ask for the setup code, passwords, PINs, tunnel tokens, one-time codes, backup files, FamZoo files or children's details. To help with an import, ask only for the column headings. If one is pasted, don't repeat it; explain how to replace it. If you need to see `.env`, ask for it with `TUNNEL_TOKEN` and `SETUP_CODE` removed.

## Common problems

| Symptom | Likely cause |
| --- | --- |
| "Cannot connect to the Docker daemon" | Docker Desktop isn't running. |
| "no configuration file provided" | The terminal is in the wrong folder. |
| "Set DATA_PATH in .env" | `.env` is missing, or was saved as `.env.txt`. |
| "port is already allocated" | Another program uses 8420. Change `HOST_PORT`, then start again. |
| Works on the computer but not on a phone | Different Wi-Fi, a guest network, the firewall, or the computer's address changed. |
| Sign-in fails over `http://` after setting `PUBLIC_URL` | Expected. With an `https://` address set, sign-in works only there. |
| "With CLIENT_IP_HEADER=CF-Connecting-IP, set PUBLIC_URL" | `PUBLIC_URL` is blank or doesn't start with `https://`. |
| No setup code in the log | A parent account already exists, or `SETUP_CODE` is set. |
| Locked after wrong tries | Wait, or reset the password with the command above. A parent can set a new PIN for a child in Settings. |
| Allowance on the wrong day | `TZ` in `.env` is wrong. |

## What it can do

- Each child has Spend, Save and Give jars and can add up to 12 in all: savings jars and side-hustle jars, which stay out of the allowance split.
- A parent can let a child's Spend jar go below zero, up to a limit for each child, with its own monthly interest on what is owed, charged on the 1st. It's off by default. Other jars never go below zero.
- Tapping a jar shows its own history with a running balance.
- Allowances are paid weekly on a chosen day, or on the 1st of every month. Interest is monthly, and a parent sets it for each jar. New savings jars start with the Save jar's rate, and others with none.
- Children can pay each other or a parent. Up to a daily limit, $10 unless changed, it needs no approval.
- Requests: ask to spend, pay me back, and money I earned. A parent can approve all, approve part or decline, with a message.
- Children can ask each other or a parent for money, and split a cost. Asking never moves money by itself.
- **Settings > Import history** reads CSV history from FamZoo or a spreadsheet. The parent matches each account to a child and jar, previews the result, then confirms. Repeats are skipped, and a whole import can be undone. Excel, HTML and PDF files must be saved as CSV first.
- **Settings > Downloads and backup** has two downloads. **Spreadsheet** is a CSV of every entry (children get only their own). **Full backup** is for parents, asks for their password, and is the file to restore from.
- Parents see a warning on Home when the daily copy is more than a day overdue. A full disk is the usual cause. Check `docker compose logs dimbledime` for "Snapshot failed".
- **Settings > AI assistants** connects assistants through MCP at `/mcp`, by signing in or with a key. Each is **Read only** or **Read and write** and sees only the children picked. Money it records waits for a parent, except within a daily limit that starts at $0. See `assistants.md`.
- Chores can repeat every day, on certain days, weekly, monthly, whenever needed, or happen once. They can be limited to some months, and can rotate between children every week on a chosen day (Monday by default) or on the 1st for monthly chores. Weekly chores restart on that same day.
- A missed chore can cost money, paid to a brother, sister or parent. A parent always decides; nothing is charged automatically.
- An upgrade changes the database the first time a new version starts. A copy named `before-upgrade-…` is kept in `/data/snapshots`.

## Not in the app yet

Notifications, loans, other currencies or languages, and allowances every two weeks or by age. Don't describe these as if they exist.

If something isn't covered here, read the files in this folder before guessing. Say when you're unsure.

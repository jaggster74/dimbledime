# How Dimbledime works and how it was made

This page is for people who want to understand, check or change the app. To install it, start with [the guides](README.md).

## The idea

Families should be able to run an allowance app for free, without handing their children's records to a company. Dimbledime counts money that parents hold. It never holds, moves or connects to real money, and that limit is deliberate: it keeps the app simple and low-risk for anyone to run.

## The parts

| File | Job |
| --- | --- |
| `src/bank.js` | The money rules: allowances, interest, chores, requests, and who may do what |
| `src/auth.js` | Passwords, sessions, lockouts and limits on sign-in tries |
| `src/db.js` | The database layout and upgrades |
| `src/server.js` | The web server, live updates and daily copies |
| `src/export.js` | The spreadsheet and backup downloads |
| `src/assistants.js` | AI assistants: connecting them, and what they may do |
| `src/reset-password.js` | Command-line password reset |
| `public/` | What the browser shows. `import.js` reads history files, and `news.js` is the **What's new** list. |
| `test/bank.test.js` | Automated tests |
| `demo/` | The public demo: the app's own files and rules, with a made-up family |
| `.github/workflows/` | Tests, the ready-made image for each release, and the demo |
| `compose.yml`, `Dockerfile` | How it runs in Docker |
| `compose.cloudflare.yml` | Optional tunnel for use away from home |

## Decisions, and why

| Decision | Reason |
| --- | --- |
| No outside code packages in the app | Less to update, and less that can be tampered with. The demo uses one, sql.js. |
| One SQLite file | Easy to back up and move. |
| Ledger entries can't be changed or deleted | Kids and parents can trust the history. **Undo** adds an opposite entry, and the database itself refuses edits. |
| Amounts are whole cents | No rounding surprises. |
| A balance is always the sum of its entries | It can't drift away from the history. |
| A missed allowance is added later, once | The computer can be off on payday. |
| Setup needs a code from the log | Nobody else can claim a new install first. |
| The data location must be chosen | Records never land somewhere unexpected. |
| Children see each other's first names only | They need to choose who to pay, but not see what the others have. |
| The import preview is a real import, taken back | What a parent sees before saving can't differ from what is saved. |
| A parent confirms every missed chore | Money is never taken by a timer. |
| A finished chore stays with the child who did it | Turns can change before a parent gets to approve it. |
| Known browsers are counted separately from strangers | A stranger's wrong guesses don't lock out the family's own phones. |
| A full backup asks for the password again | It holds everyone's records, so an unlocked phone isn't enough. |
| Assistants ask, and parents approve in the app | Anyone might be talking to an assistant, so nothing said to it counts as a parent's OK. |
| Assistants can connect only for 15 minutes after a parent asks | A link in a message can't lead to the approval page at some other time. |
| The container has no extra privileges and a read-only system | If something goes wrong in the app, there's less it can reach. |
| Its own Cloudflare tunnel | It doesn't touch other tunnels, and opens no port. |

## What's been built

See the [revision history](../CHANGELOG.md). Before 0.3.0, Dimbledime was a prototype under another name.

## How it was checked

- **Automated tests** run on every pull request, on two versions of Node. A second check builds the real container, restarts it, and tries a backup and restore.
- **Browser tests** with two devices were run by hand during development. They aren't in this repository.
- **Reviews:** the code was written with an AI assistant and reviewed by others, including one in a different company's tool. They found real problems, which were fixed before release.

**It hasn't had a professional security audit.** That's one reason the guides put a private network or a second sign-in in front of it.

Not yet tested: connecting the real Claude, Gemini and ChatGPT apps (Grok Bot, Grok Build, Antigravity and the official MCP software have connected), Tailscale Serve, Docker Desktop on Windows and Mac, installing on an iPhone, children's devices with parental controls such as Google Family Link, and a Raspberry Pi. Reports are welcome.

## Ideas for later

Nothing here is promised:

- Other currencies and languages
- Allowances every two weeks or by age
- Loans, shared bills, first-come chores, and a shared family tablet
- Notifications
- An Android app file that works with any family's server

## Change it

The license is MIT, so you can use, change and share it. Development steps are in the [README](../README.md#development).

To help out, see [Contributing](../CONTRIBUTING.md). To report a security problem, see [Security](../SECURITY.md).

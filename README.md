<p align="center"><img src="public/icon-192.png" alt="Dimbledime's icon: a smiling coin in a purple wizard hat" width="112"></p>

<h1 align="center">Dimbledime</h1>

<p align="center"><b>A free allowance app your family runs at home.</b><br>
Kids watch their money pile up in jars. You hold the real money, and the app keeps count.</p>

<p align="center"><a href="https://jaggster74.github.io/dimbledime/"><b>Try the demo</b></a> &nbsp;·&nbsp; <a href="docs/install.md">Install it</a> &nbsp;·&nbsp; <a href="docs/README.md">Guides</a> &nbsp;·&nbsp; <a href="CHANGELOG.md">What's new</a></p>

<p align="center">
<img src="docs/images/child-home.png" alt="A child's page, with five jars of colored coins" width="30%">
<img src="docs/images/parent-home.png" alt="A parent's page, with each child's jars and total" width="30%">
<img src="docs/images/chores.png" alt="The chores page, with chores to approve and whose turn it is" width="30%">
</p>

## What it does

- **Jars.** Every child has Spend, Save and Give, and can add more, such as clothes, camp or a side hustle.
- **Allowance that pays itself,** weekly or monthly, split between the jars the way you choose.
- **Chores** that repeat, take turns between kids, and pay once you approve them.
- **Interest you set for each jar,** so saving pays off.
- **Asking and sending.** Kids ask before they spend, pay each other, and split a cost.
- **Goals** that fill up as they save.
- **Borrowing, if you allow it,** with a limit and interest, to learn what it costs.
- **Your history comes along.** Import from FamZoo or any spreadsheet, and download everything whenever you like.
- **AI assistants, if you want them.** Connect Claude, Grok, Gemini or ChatGPT, and choose what each can see and do.

It works in any browser, and can be installed like an app on phones. It doesn't hold, move or connect to real money, has no ads or tracking, and contacts no outside services by itself.

## Is it for you?

It's a good fit if you have a computer that can stay on, and you're happy to hold the money yourself. If you want a debit card for your kids, or a company to call when something breaks, choose a commercial service instead.

> **This is an early version.** One family has used it, and it hasn't had a professional security audit. Keep it on your home network, or put a second sign-in in front of it, and keep backups.

## Get started

**Never run a server?** Follow [the step-by-step install](docs/install.md). Allow about an hour. You only need to copy and paste, and an AI assistant can help if you get stuck.

**Know Docker?** Download the [newest release](https://github.com/jaggster74/dimbledime/releases/latest), then, in its folder:

```sh
cp .env.example .env             # set your time zone
docker compose up -d
docker compose logs dimbledime   # shows the first-time setup code
```

Open `http://YOUR-SERVER:8420`. [Run it on your own server](docs/server.md) covers HTTPS, proxies, tunnels, backups and sign-in protection.

## Guides

| Guide | For |
| --- | --- |
| [Install at home](docs/install.md) | Setting it up on a Windows PC or Mac |
| [Use it with your family](docs/family-guide.md) | Adding kids, allowances and chores |
| [Look after it](docs/care.md) | Backups, updates and fixing problems |
| [Use it away from home](docs/anywhere.md) | Tailscale or Cloudflare, and installing on phones |
| [Connect an AI assistant](docs/assistants.md) | Let Claude, Grok, Gemini or ChatGPT read the jars |
| [Get help from an AI assistant](docs/use-ai.md) | What to say, and what never to share |
| [Run it on your own server](docs/server.md) | Settings and details for people who know Docker |
| [How it works](docs/project.md) | Design decisions and ideas for later |

## Privacy

The app has no analytics and contacts no outside services. Installing it downloads the image from GitHub or Docker, and nothing about your family is sent. If a parent connects an AI assistant, that assistant can read the records of the children they picked. Dimbledime stores first names or nicknames, usernames, hashed passwords and the ledger. Children can see only their own records, plus the first names of others in the family so they can pay them. Archiving someone hides their records but does not erase them, and a parent can restore them.

## Not included yet

Push notifications, family loans, shared bills, and other currencies or languages. See [ideas for later](docs/project.md#ideas-for-later).

## Development

Node 22.13 or later. There are no packages to install.

```sh
npm test
npm start    # data goes in ./data
git config core.hooksPath .githooks   # block .env files, databases, keys and private addresses
```

The commit hook refuses `.env` files, databases, private keys and private network addresses. List your own hostnames and paths in `.private-words` to block those as well. That file is never committed.

`node demo/build.mjs` makes [the demo](https://jaggster74.github.io/dimbledime/) from the app's own files, in `demo/site`.

SQLite comes from Node's built-in module, which prints an "experimental" warning on some Node versions.

## Questions, ideas and problems

Open an issue, which is public, or use the private [feedback form](https://docs.google.com/forms/d/e/1FAIpQLScJDmNFfGXT0JyIJRpKBih8eh6hMg5JcSNaFqvTfK7HEzeC9Q/viewform), which is a Google Form and needs no account. To help with the code or guides, see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

MIT. The bundled Fredoka and Nunito fonts are under the SIL Open Font License, in `public/fonts`. The demo also uses [sql.js](https://github.com/sql-js/sql.js), under the MIT license.

Dimbledime is an independent project. It isn't connected with, or endorsed by, FamZoo or any other company it mentions.

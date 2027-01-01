# Contributing

Thanks for helping. You don't have to write code: trying the [install guide](docs/install.md) and saying where you got stuck is one of the most useful things you can do.

## Keep your family out of it

Issues, pull requests and screenshots are public, for good. Use made-up names and amounts. Never include real names, home network details, database or history files, passwords, PINs, setup codes or tokens.

Found a security problem? Report it privately, as described in [SECURITY.md](SECURITY.md).

## Suggest something

No GitHub account, or would you rather not post in public? Use the private feedback form, [a Google Form](https://docs.google.com/forms/d/e/1FAIpQLScJDmNFfGXT0JyIJRpKBih8eh6hMg5JcSNaFqvTfK7HEzeC9Q/viewform).

Otherwise, open an issue first and describe what your family needs, not only the feature. The [ideas for later](docs/project.md#ideas-for-later) are a good place to look.

Two things won't change: Dimbledime never holds or moves real money, and it has no ads or analytics and doesn't send your records to any company.

## Change the code

1. You need Node 22.13 or later. There are no packages to install, and new ones need a very good reason.
2. Run `git config core.hooksPath .githooks` once. It blocks `.env` files, databases, private keys and private network addresses. It can't spot names, passwords or tokens, so list your own words in a file called `.private-words`, and read your changes before you commit them.
3. Keep each change small, and add a test. Run `npm test`.
4. Describe the change in plain words in `CHANGELOG.md`. If people will notice it, add a short line to `public/news.js` too.
5. If people will notice it, update the [family guide](docs/family-guide.md) too. Write for someone who has never run a server.

The rules about money are in `src/bank.js`. [How it works](docs/project.md) explains the main decisions. In particular, ledger entries are never edited or deleted, and nothing takes money from a child unless the child or a parent chooses it, apart from interest a parent has turned on.

AI-written code is welcome if you've read it, run it and can explain it. Most of this project was written that way.

By contributing, you agree that your work is shared under the [MIT License](LICENSE).

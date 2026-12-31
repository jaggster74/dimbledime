# Security

Dimbledime holds children's names and what they earn and spend, so security reports matter.

## Report a problem privately

Please don't open a public issue. On this project's GitHub page, choose **Security**, then **Report a vulnerability**. Only the maintainers can see it.

Say what you did, what happened, and which version you have. The version is at the bottom of **Settings** in the app. Use made-up names and amounts, and never send your database, passwords, PINs, setup code or tunnel token.

This is a small volunteer project. Reports are read and taken seriously, but there's no guaranteed response time and no reward.

## Which versions get fixes

Only the newest one. [Update](docs/care.md#update) before reporting, if you can.

## What to know before you rely on it

- It hasn't had a professional security audit.
- It's meant for a home network. If it can be reached from the internet, put a second sign-in in front of it, as [the guide](docs/anywhere.md) explains.
- Over plain HTTP, passwords and PINs cross your network unencrypted.
- Anyone who can sign in to the computer it runs on can read its data. So can anyone who has a backup file.
- A parent account can see and change everything in the family.
- An AI assistant a parent connects can read the records of the children they picked, and the company that runs it receives them. See [Connect an AI assistant](docs/assistants.md).

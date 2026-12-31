# Get help from an AI assistant

An AI assistant, such as Claude, ChatGPT or Gemini, can walk you through the setup, explain an error or tell you what a word means. The free versions are usually enough.

It can also be wrong while sounding sure. This page shows how to get good help safely.

## Start with this message

1. Open a new chat with the assistant.
2. Attach two files from the `docs` folder: **`for-your-ai.md`** and the guide you're following, such as **`install.md`**. The first one is written for the AI and tells it how Dimbledime really works, so it guesses less.
3. Paste this, changing the parts in capitals:

```
I'm setting up a family allowance app called Dimbledime on my own computer. I'm not a technical person. I've attached its guide and a fact sheet written for you.

My computer: WINDOWS 11 / MAC
Where I am: STEP NUMBER, or "I haven't started"

Please:
- Give me one step at a time, then wait for me to say what happened.
- Tell me what I should see if it worked.
- Before any command, say in one plain sentence what it does.
- Follow the attached guide. If you want to do something different, tell me why first.
- Warn me before anything that could delete data or let people outside my home reach my computer.
- If you're not sure, say so.
```

**Can't attach files?** Open the file, copy all the text and paste it into the chat.

## When something goes wrong

Copy the error and send it with this:

```
I did this step: PASTE THE STEP
I expected: WHAT THE GUIDE SAID
I got this instead: PASTE THE MESSAGE

What does it mean in plain words? Give me the safest thing to try first, and how to undo it.
```

A screenshot works too. Check it for private things first.

If two or three fixes haven't worked, stop and say:

```
Let's stop trying fixes. List what we've changed so far, how to undo each one, and what we know for certain about the problem.
```

## Before you run a command you don't understand

```
Explain this command piece by piece, in plain words. Could it delete anything, change my security or affect other programs? PASTE THE COMMAND
```

For anything that looks risky, ask a second AI assistant the same question. If they disagree, don't run it.

## Never share these with an AI

- Your setup code, passwords or PINs
- Keys made in **Settings > AI assistants**
- A **tunnel token**, or your `.env` file if it has one in it. A tunnel token is a long code that often starts with `eyJ`
- Any code sent to your email or phone
- Backup files or FamZoo downloads, because they hold your family's records
- Your children's full names, birthdays or school

If you share one by accident, change it. Ask the assistant how to replace that particular thing, without pasting it again.

## Stop if the AI suggests any of these

These are sometimes right in other situations, but not for this app.

| If it says | Why to stop |
| --- | --- |
| `docker compose down -v` | The `-v` **deletes all your family's records.** |
| `docker volume rm`, `docker volume prune` or anything with `prune --volumes` | It can delete your records too. |
| "Reset to factory defaults" or "Clean / Purge data" in Docker Desktop | Same problem. |
| "Forward a port" or "open port 8420 on your router" | It lets strangers reach your computer. |
| "Turn off your firewall" or antivirus | It leaves your computer unprotected. |
| "Turn off Cloudflare Access" or "make it public" to fix a sign-in problem | It removes the lock from the front door. |
| "Edit the database directly" | It can break the record of who has what. |

You can answer: "The guide says not to do that. What else can we try?"

## AI that can use your computer

Some assistants can run commands themselves instead of telling you what to type. If you use one:

- Make a [backup](care.md#back-up) first.
- Keep the setting that asks your permission each time.
- Read each request. If you don't understand it, choose no and ask.
- Type passwords, codes and tokens yourself.
- Start with this:

```
Read docs/for-your-ai.md and docs/install.md in this folder first. Look around, but don't change anything yet. Then tell me your plan in plain words and wait for my OK before each change.
```

## Ask it for ideas too

AI is good at the parts that aren't technical:

- "My kids are 7 and 12. What's a sensible weekly allowance and chore list?"
- "Explain spend, save and give to a 6-year-old."
- "My son wants a $60 skateboard and saves $4 a week. How do I explain how long that takes?"

## Want to change the app?

Dimbledime is open source, so you can. If you'd like an AI to change how it works, try it on a **copy** with made-up kids first, never on the one your family uses. [How Dimbledime works](project.md) is a good file to give it.

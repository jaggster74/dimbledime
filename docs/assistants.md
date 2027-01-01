# Connect an AI assistant

You can let Claude, Grok, Gemini, ChatGPT or another assistant look at the jars, so you can ask things like "How much has Maya saved for her skates?" or "Which chores are left this week?"

It's off until you turn it on. This page is for parents.

**The address to give an assistant is your Dimbledime address with `/mcp` at the end,** such as `https://dimbledime.example.com/mcp`. You can copy it from **Settings**, under **AI assistants**. An assistant that wants the details can read [For the assistant](#for-the-assistant).

## What an assistant can do

You choose one of these each time you connect one, along with which children it can see:

| | Read only | Read and write |
| --- | --- | --- |
| See balances, chores, goals and history | Yes | Yes |
| Record spending or add money | No | Yes, but it waits for your OK beyond a daily limit you set. The limit starts at $0, and each assistant and key has its own. |
| Move money between one child's own jars | No | Yes |
| Add a goal or a chore | No | Yes. A chore pays only after you approve the finished work. |
| Mark a chore done | No | Yes, but it always waits for your OK |

No assistant can approve anything, change allowances, interest, limits or existing chores, send money from one child to another, undo entries, see passwords, or download a backup.

Everything it does is labeled with its name. If a brother or sister wasn't picked, their name is left out of what it reads, and money sent between them shows only the amount. An old name or nickname someone typed can still show up.

## Before you connect one

- **Your children's details go to that company.** The names, balances, chores and descriptions an assistant reads are sent to whoever runs it. Its own privacy settings decide what happens next. Using nicknames in Dimbledime helps.
- **Anyone who can use the assistant can use this.** That includes a child on your unlocked phone, or talking to a shared speaker. That's why money waits for you in the app. If your children can use it, choose **Read only**, or leave the daily limit at $0. Even at $0, moves between a child's own jars, goals and new chores happen right away.
- **A secret word wouldn't help.** The assistant would see it, may remember it, and children overhear things. The app checks for a parent's own sign-in instead.
- **Descriptions can be written by children.** Dimbledime tells assistants never to treat them as instructions, but no assistant is perfect. Be careful if the same assistant can also send email or spend money for you.

## 1. Give Dimbledime an address assistants can reach

Assistants on the web connect from their own company's computers, so your home network and Tailscale aren't enough. You need the [Cloudflare setup](anywhere.md#cloudflare), plus [one more change](#let-assistants-through-cloudflare).

Tools that run on your own computer, such as Claude Code, can use your home or Tailscale address.

## 2. Connect it

1. In Dimbledime, sign in as a parent and open **Settings**. Tap **AI assistants**, then choose **Connect an assistant**. You have 15 minutes.
2. Copy the address it shows. It ends in `/mcp`.
3. Add it in the assistant. Menus change often, so names may differ a little:

   | Assistant | Where to add it |
   | --- | --- |
   | Claude | On the web, open your connectors, then **Add**, **Custom**, **Web**. Choose **Sign in now**, and **Register automatically** if it asks. |
   | Grok | Go to grok.com/connectors, then **New Connector**, then **Custom**. |
   | Grok Bot | In a chat with your bot, type "Add a custom MCP server called dimbledime at" and the address. Check the address it shows, choose **Add it**, then **Authorize**. Every bot on your account can then use it. |
   | Gemini | On a computer, open gemini.google.com, then **Settings**, **Connected Apps**, **Add a custom app**. Google limits this to some accounts and countries. |
   | ChatGPT | On the web, open **Plugins**, then **+**, then **Add custom MCP server**. Choose **OAuth**. Some plans can only read. |

4. The assistant sends you to a Dimbledime page. **Check that it names the site you started from.** Pick the children and what it can do, type your password, and choose **Connect**.
5. Start a **new chat**, then ask, "What are the balances in Dimbledime?"

Only approve that page when you've just started connecting something yourself.

## Tools that use a key

Command-line tools can sign in the same way, or use a key. In **Settings > AI assistants**, choose **Make a key**, and copy it when it's shown.

```
claude mcp add --transport http dimbledime YOUR-ADDRESS/mcp --header "Authorization: Bearer YOUR-KEY"
grok mcp add --transport http dimbledime YOUR-ADDRESS/mcp --header "Authorization: Bearer YOUR-KEY"
agy mcp add --type http -H "Authorization: Bearer YOUR-KEY" dimbledime YOUR-ADDRESS/mcp
```

Most of these tools look for new connections only when they start, so restart the tool, or start a new session, while Dimbledime is running.

Treat a key like a password. Never paste it into a chat, and make a separate one for each tool.

## For the assistant

You can send your assistant a link to this page. This part is for it.

- **Address:** the family's Dimbledime address plus `/mcp`. It speaks the Model Context Protocol over streamable HTTP. Use that, and not the app's own `/api` addresses.
- **Sign-in:** OAuth 2.1 with PKCE and dynamic client registration, or a key sent as `Authorization: Bearer`. Discovery starts at `/.well-known/oauth-protected-resource/mcp`. A parent approves each connection in a browser. Never ask for a parent's password or a key in a chat.
- **Answers "not found":** nothing is connected, and no parent has chosen **Connect an assistant** in the last 15 minutes. Ask the parent to do that, then try again.
- **Shows a Cloudflare sign-in page:** the parent hasn't [let assistants through Cloudflare](#let-assistants-through-cloudflare) yet. Don't try to get around it.
- **Tools for reading:** `family_overview`, `money_history`.
- **Tools for changes,** only with read and write: `record_spending`, `add_money`, `move_money`, `add_goal`, `add_chore`, `mark_chore_done`. Some wait for a parent, and the answer says so.

## Change or disconnect one

In **Settings**, choose **Change** or **Disconnect** beside it. Disconnecting works right away, and drops anything it asked for that's still waiting. Restoring a backup drops those too. Disconnecting doesn't erase what the assistant already saw.

Assistants also stop when:

- the parent who connected them changes or resets their password, or is archived
- they haven't been used for 90 days (keys don't run out)
- one of Dimbledime's own backups is restored

If you restore a copy of the database made by other backup software, look at the list in **Settings** and disconnect anything you had already disconnected.

If something looks wrong, disconnect it first, then open **Activity**, tap each entry and choose **Undo this**.

## Let assistants through Cloudflare

Cloudflare's sign-in page is made for people, so an assistant can't get past it. These steps let six addresses through. Dimbledime checks for its own key or sign-in there, and answers "not found" while nothing is connected. **Everything else stays behind Cloudflare's sign-in,** including the page where you approve an assistant.

The six addresses are:

```
/mcp
/oauth/token
/oauth/register
/.well-known/oauth-protected-resource
/.well-known/oauth-protected-resource/mcp
/.well-known/oauth-authorization-server
```

1. In **Zero Trust > Access controls > Applications**, edit your Dimbledime application. For its address, add a **public path override** for each of the six. Enter them exactly, with no `*`. Don't add `/oauth/authorize`.
2. In your tunnel's **Routes**, add a second **published application** with the same address and the same service, `http://dimbledime:8420`. For the path, enter:

   ```
   ^/(mcp|oauth/(token|register)|\.well-known/oauth-(protected-resource(/mcp)?|authorization-server))$
   ```

   Leave **Protect with Access** off for this one.
3. Move the new route **above** the first one, which keeps **Protect with Access** on.
4. Check it in a private browser window. Your usual address, and the same address with `/oauth/authorize` added, must both show Cloudflare's sign-in page. So must `/api/state` and `/mcp/`, with the slash at the end. The address with `/mcp` added should show a short error from Dimbledime instead.

If an assistant still can't connect, Cloudflare may be blocking it as a bot. Look in **Security > Events** for blocked visits to those addresses.

To undo this, delete the second route, then the six overrides.

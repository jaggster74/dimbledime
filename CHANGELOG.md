# Revision history

What changed in each version of Dimbledime, newest first. Dates are when the version was finished.

The version you have is at the bottom of **Settings** in the app, and the main changes are there under **What's new**. In versions before 0.6.0, open `package.json` in your Dimbledime folder and look for `version`. To get a newer one, follow [Update](docs/care.md#update).

## 0.13.0 (2027-01-01)

**New**

- **What's new,** in **Settings**, shows the main changes in each version. Children see only the ones that matter to them.

## 0.12.0 (2027-01-01)

**New**

- **A simpler look.** Home shows each child's total, with smaller jars and fewer buttons. Less common jobs moved into a **…** menu.
- **Approve all** finished chores in one step, after a list of what you're approving.
- **Activity** can show one child, and groups entries by month. Tap an entry for its details and **Undo**.
- Icons at the bottom of the screen, with a red number when something is waiting for you.
- [A demo](https://jaggster74.github.io/dimbledime/) with a made-up family.
- A ready-made Docker image for each release, so nothing has to be built. Add `--build` to build your own.

**Changed**

- Chores waiting for your OK say which child did them.
- A full jar now holds $500 or more, not $80. Before, $80 and $300 looked the same.
- Children's jars are on a light card, and their main page has four buttons with icons.
- In **Settings**, imports, downloads and AI assistants fold away. **Archive** moved into the **…** menu.
- Forms open at the bottom of the screen on phones, and you tap a color to pick it.
- The README is shorter. Details for servers moved to [their own guide](docs/server.md).

**Fixed**

- On a shared device with two tabs open, a form or list a parent had left open could stay on screen after a child signed in from the other tab. Now every tab clears itself right away when someone signs in or out. Anything the first person started stops there, and the server refuses a request from a page that still shows someone else.

Nothing about your records or the database changes.

## 0.11.0 (2026-12-31)

**New**

- Each jar has its own monthly interest, for each child. Savings can earn more than the other jars, and a clothing budget can earn none. Tap a jar and choose **Rename or change**, or set them all in **Settings > Edit** beside the child.

**Changed**

- After this update every jar earns what it did before, until you change it. Spend, Give and side-hustle jars can now earn interest too, and start at 0.
- Interest doesn't count as money a side hustle made.
- AI assistants see the interest of each jar, instead of one rate for savings.
- The app no longer trusts any answer that Dimbledime itself didn't send, so a message from a proxy can't pass for a saved change or a backup.
- If two parents change the same jar at once, the second is asked to open it again.
- A jar with a goal can't be closed until the goal is removed. Closing it used to delete the goal.

## 0.10.1 (2026-12-31)

**New**

- While Dimbledime is being updated or is off, the app says so and catches up by itself when it's back. Before, people could see "Something went wrong" or an error page, and a maintenance page could pass for a saved change.
- **Note to the family,** in **Settings**. A parent can post a short note that everyone sees for a day, such as "Updating at 8 PM."
- The address for AI assistants is always shown in **Settings**, and the guide has a part written for the assistant.

**Fixed**

- Grok Bot and Cursor were refused when they tried to sign in, because they list an app address beside their web one.

**Changed**

- Chores no longer use up a number, or write to the disk, each time the app checks for new ones.
- The guide for AI assistants says to start a new chat or restart the tool after connecting.

## 0.10.0 (2026-12-31)

**New**

- **Connect an AI assistant,** such as Claude, Grok, Gemini or ChatGPT, and ask it about the jars. It's off until a parent turns it on, in **Settings**.
- For each one you choose which children it can see, and **Read only** or **Read and write**.
- Money an assistant records waits for a parent's OK, except within a daily limit you can set. No assistant can approve anything or change allowances, limits or existing chores.
- What an assistant does is labeled with its name, in **Activity**, on chores and goals, and in the spreadsheet.
- Changing or resetting a parent's password disconnects the assistants they connected.
- Keys for command-line tools.
- A guide: [Connect an AI assistant](docs/assistants.md).

**Changed**

- Typing your password correctly no longer counts toward the limit on tries.
- After a backup is restored, everyone signs in again and assistants have to be connected again.
- Existing records are upgraded the first time this version starts. A copy from just before is kept with the daily backups.

## 0.9.0 (2026-12-30)

**New**

- **Download a spreadsheet** of every entry, in **Settings**, for Excel, Google Sheets or another copy of Dimbledime. Children can download their own history.
- **Download a full backup** in **Settings**, with no commands to type. It asks for your password, because the file holds the whole family's records.
- Parents see a warning on **Home** when the app's own daily copy is more than a day overdue.

**Changed**

- Daily copies no longer hold sign-ins, and ones already made are cleaned when this version starts. After a restore, everyone signs in again.
- The app starts even if it can't make its folder for daily copies.

## 0.8.1 (2026-12-29)

The first public version.

**Fixed**

- Changing your password could use up one of your tries if the server got busy halfway through.
- A stray space around `CLIENT_IP_HEADER` could skip a safety check.
- When an import needs money added to Spend first, the steps now mention the limit you'll need.

**Guides**

- How to report a security problem privately, and how to contribute.
- A private Google Form for questions and ideas, for people without a GitHub account.

## 0.8.0 (2026-12-24)

**New**

- **Tap a jar to see its own history:** what went in, what went out and the balance after each entry. You can show only money in or only money out.
- **Going below zero.** You can let a child's Spend jar go below zero, up to a limit you set for each child, and set the monthly interest on what they owe. It's off until you turn it on.
- Forms say when a payment would take a child below zero, and what it will cost them.
- Requests waiting for your OK say so too, before you approve them.

**Changed**

- Renaming a jar or changing its color is now a button on the jar's own page.

**Fixed**

- Two parents editing the same child at the same time could undo each other's changes.
- A **Missed** or **Approve** form left open while a chore was sent back and finished again is now refused.
- Giving a finished chore to another child and then back again no longer asks the first child to do it twice.
- The app couldn't start if its files were private to the account that built it.
- An import can no longer leave a jar below zero, except Spend within its limit. The preview says which jar it is and what to do.
- Interest could be a cent low with a rate like 2.3%.
- Undoing one side of an imported move between two jars could add money that wasn't there. It's now refused. Undo the whole import, or use Move.

## 0.7.0 (2026-12-24)

**New**

- **More ways to repeat a chore:** every day, certain days, every week, every month, once, or whenever it's needed.
- **Seasonal chores.** Mowing can run April to October, and shoveling November to March.
- **Taking turns.** Pick the children, and the chore moves to the next one every Monday, or another day you choose. Monthly chores move on the 1st. Children see which turns they have next.
- Chores can be edited, and can pay nothing.
- A chore that wasn't done in time, and has a cost, waits for a parent to decide. Nothing is charged automatically.
- If a chore changed while you had it open, on another parent's phone for example, the app asks you to look again before doing anything.

**Changed**

- Weekly chores now start again on the same day each week (Monday unless you change it), not seven days after they were approved. After updating, a weekly chore finished last week is ready to do again.

**Fixed**

- If a sign-in expired during an import, the choices you had made could be lost.

## 0.6.1 (released as part of 0.7.0)

**Fixed**

- After an update, browsers could keep showing the old version for hours, even after a reload. Each app file now has an address that changes when the file does.
- An app left open notices when the server has a newer version and loads it. If you're in the middle of something, it shows an **Update now** button instead.

## 0.6.0 (2026-12-23)

**New**

- **Import from FamZoo,** or from any spreadsheet saved as CSV. You match each account to a child and jar, see the result before anything is saved, and can undo a whole import. Importing the same file twice adds nothing. FamZoo's own CSV layout is recognized.
- **Monthly allowances,** paid on the 1st, as well as weekly.
- **Spending jars** for things like clothes, which don't earn interest.
- **Ask for money.** Children can ask a brother, sister or parent, and parents can ask children. The other person taps Pay or No thanks.
- **Split a cost** between several people.
- **Say thanks** for money received, and **Pay again** to start the same payment.
- **Reminders.** One a day for each unanswered ask.
- The app's version is shown at the bottom of **Settings**.

## 0.5.0 (released as part of 0.6.0)

**New**

- **More jars.** Children and parents can add jars, choose a color, and save toward a goal in each one.
- **Side-hustle jars.** They stay out of the allowance split and show money in, money out and profit.
- **Paying each other.** Children can send money to a brother, sister or parent. Up to $10 a day goes straight through, and more needs a parent's OK. Parents can change the limit in Settings.
- **Missed chores can cost money.** A parent says who did it instead, and the child pays that brother, sister or parent.
- **More kinds of request.** "Pay me back" and "Money I earned", as well as asking to spend.
- **Better answers.** Parents can approve part of a request and add a message. Children can see the answers and cancel a request.

**Good to know**

- Existing records are upgraded the first time this version starts. A copy from just before is kept with the daily backups.
- Children can now see the first names of the others in the family, so they can choose who to pay. They still can't see each other's jars, balances or usernames.

## 0.4.3 (released as part of 0.6.0)

**New**

- A new app icon: a smiling coin in a wizard hat.
- Step-by-step guides for beginners, including how to get help from an AI assistant.
- This revision history.

## 0.4.2 (2026-12-22)

**New**

- Works behind Cloudflare Access. When its sign-in expires, the app shows the sign-in page again or offers a **Sign in again** button.
- An optional tunnel setup for using the app away from home, with no open ports.

**Safer**

- Changing a password now makes the app forget every browser that had signed in.
- Another site on the same domain can't plant a fake sign-in cookie.
- PINs with repeating patterns, such as 121212, are refused.

**Fixed**

- Setup and password changes no longer use up a try when the server is busy.
- Live updates stop soon after a password is reset from the command line.
- The memory limit is now 384 MB, because many sign-ins at once came close to the old one.

## 0.4.1 (2026-12-22)

**Fixed**

- A stranger could block sign-in for everyone using a new browser. Tries are now limited for each address.
- A request that was held open could still go through after its account was archived.

## 0.4.0 (2026-12-22)

**New**

- Parents can be archived and restored.
- A password reset also unlocks the account.

**Safer**

- Locks after wrong tries survive a restart.
- You must choose where records are kept, so they never land somewhere unexpected.

## 0.3.0 (2026-12-22)

First version of the app under this name: Spend, Save and Give jars, weekly allowances, savings interest, chores, goals, spending requests, live updates between devices, and Docker setup.

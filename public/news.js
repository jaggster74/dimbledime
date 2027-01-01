// What's new, in Settings. Newest first, a few short lines each, in words a child can read.
// "all" is for everyone, and "parents" is for what children don't see. CHANGELOG.md has the details.
export const NEWS = [
  { v: '0.13.0', day: '2027-01-01', title: 'Version history', all: ['This list. Tap a version to see what changed.'] },
  { v: '0.12.0', day: '2027-01-01', title: 'A simpler look', all: ['Bigger, clearer buttons with icons, and a red number when something is waiting.', 'Jars keep filling up to $500.', 'Tap an entry in Activity for its details.'], parents: ["Each child's total on Home, and Approve all for finished chores.", 'Every tab clears itself when someone signs in or out.'] },
  { v: '0.11.0', day: '2026-12-31', title: 'Interest for each jar', all: ['Each jar can earn its own interest.'], parents: ['Set it on the jar, or for every jar in Settings > Edit.', "A jar with a goal can't be closed by mistake."] },
  { v: '0.10.1', day: '2026-12-31', title: 'Notes to the family', all: ['The app says so when it is off or being updated.'], parents: ['Post a note that everyone sees for a day.'] },
  { v: '0.10.0', day: '2026-12-31', title: 'AI assistants', parents: ['Connect Claude, Grok, Gemini or ChatGPT, and choose what each can see and do.', 'Money an assistant records waits for your OK, unless you allow an amount each day.'] },
  { v: '0.9.0', day: '2026-12-30', title: 'Downloads', all: ['Download your history as a spreadsheet.'], parents: ['Download a full backup without typing commands.', 'A warning on Home if the daily copy stops working.'] },
  { v: '0.8.1', day: '2026-12-29', title: 'Small fixes', parents: ['The first public version.'] },
  { v: '0.8.0', day: '2026-12-24', title: 'Jar history and borrowing', all: ['Tap a jar to see what went in and out.', 'See what you would owe before you spend more than you have.'], parents: ["Let a child's Spend jar go below zero, with a limit and interest."] },
  { v: '0.7.0', day: '2026-12-24', title: 'Better chores', all: ['Take turns on chores, and see which ones are yours next.'], parents: ['Chores can repeat on certain days, every month, in season, or when needed.', 'You decide what happens when a chore is missed.'] },
  { v: '0.6.0', day: '2026-12-23', title: 'Paying each other', all: ['Send money, ask for money and split a cost.', 'Say thanks, or start the same payment again.', 'Add your own jars, with a goal or for a side hustle.', 'The coin in a wizard hat.'], parents: ['Import your history from FamZoo or a spreadsheet.', 'Monthly allowances.'] },
  { v: '0.4.2', day: '2026-12-22', title: 'Away from home', parents: ['Use it away from home through Cloudflare, with no open ports.', 'Stronger sign-in protection.'] },
  { v: '0.4.1', day: '2026-12-22', title: 'Safer sign-in', parents: ["A stranger's wrong guesses can't block sign-in for everyone."] },
  { v: '0.4.0', day: '2026-12-22', title: 'Managing parents', parents: ['Archive a parent, and bring them back later.', 'Resetting a password also unlocks the account.'] },
  { v: '0.3.0', day: '2026-12-22', title: 'The first Dimbledime', all: ['Spend, Save and Give jars, allowances, chores and goals.'] },
];

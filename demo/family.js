// The made-up family in the demo.
import { openDb } from './src/db.js';
import { Bank } from './src/bank.js';

const DAY = 86400e3, noon = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
let at = null;

// A new bank with a parent and three children, and six weeks of history.
export function family() {
  const bank = new Bank(openDb('demo'), () => at ?? new Date());
  const day = (n) => { at = new Date(noon().getTime() - n * DAY); bank.catchUp(); };
  day(45);
  const sam = { id: bank.addUser('parent', { username: 'sam', name: 'Sam' }, 'x'), role: 'parent' };
  const kid = (name, allowance, split, rate) => { bank.act(sam, 'addChild', { name, username: name.toLowerCase(), allowance, weekday: 6, split, rates: { save: rate }, debt: 2000, debtRate: 5 }, 'x'); return { ...bank.one('SELECT id, role FROM users WHERE name = ?', name) }; };
  const maya = kid('Maya', 1500, { spend: 50, save: 40, give: 10 }, 1), leo = kid('Leo', 1000, { spend: 60, save: 30, give: 10 }, 1), ada = kid('Ada', 500, { spend: 50, save: 40, give: 10 }, 1);
  const P = (a, o) => bank.act(sam, a, o), M = (a, o) => bank.act(maya, a, o), L = (a, o) => bank.act(leo, a, o);
  M('addJar', { child: maya.id, name: 'Lawn business', kind: 'hustle', color: 'green' });
  M('addJar', { child: maya.id, name: 'Camera', kind: 'save', color: 'purple' });
  L('addJar', { child: leo.id, name: 'Scout camp', kind: 'save', color: 'teal' });
  const [lawn, camera, camp] = [bank.jars(maya.id)[3].key, bank.jars(maya.id)[4].key, bank.jars(leo.id)[3].key];
  M('addGoal', { child: maya.id, jar: camera, name: 'Used camera', target: 12000 });
  L('addGoal', { child: leo.id, jar: camp, name: 'Camp fee', target: 6000 });
  bank.act(ada, 'addGoal', { child: ada.id, name: 'Art set', target: 2500 });
  P('add', { child: maya.id, amount: 2000, jar: 'split', note: 'Birthday from Grandma' });
  day(38); P('add', { child: maya.id, amount: 4500, jar: lawn, note: 'Earned: Two lawns' }); P('spend', { child: maya.id, amount: 1125, jar: lawn, note: 'Gas and trimmer line' });
  day(31); P('add', { child: maya.id, amount: 6000, jar: lawn, note: 'Earned: Leaf cleanup' }); M('move', { child: maya.id, amount: 3500, from: lawn, to: camera }); P('add', { child: leo.id, amount: 1500, jar: camp, note: 'Popcorn sale' });
  day(20); P('spend', { child: leo.id, amount: 899, jar: 'spend', note: 'Trading cards' }); P('spend', { child: ada.id, amount: 400, jar: 'spend', note: 'Stickers' });
  day(9); P('add', { child: maya.id, amount: 3500, jar: lawn, note: 'Earned: Snow shoveling' }); P('spend', { child: maya.id, amount: 1800, jar: lawn, note: 'New shovel' });
  const three = [maya.id, leo.id, ada.id];
  for (const [i, title, pay, cost] of [[0, 'Dishes', 200, 300], [1, 'Take out trash', 150, 200], [2, 'Vacuum upstairs', 200, 0]]) P('addChore', { kids: [...three.slice(i), ...three.slice(0, i)], title, pay, cost, every: 'week' });
  P('addChore', { kids: [ada.id], title: 'Make bed', pay: 0, cost: 0, every: 'days', days: 127 });
  P('addChore', { kids: [leo.id], title: 'Feed the dog', pay: 50, cost: 0, every: 'days', days: 127 });
  P('addChore', { kids: [maya.id, leo.id], title: 'Mow the lawn', pay: 1000, cost: 0, every: 'week', from: 4, to: 10 });
  P('addChore', { kids: [leo.id, maya.id], title: 'Shovel the sidewalk', pay: 500, cost: 0, every: 'need', from: 11, to: 3 });
  day(2); M('request', { kind: 'spend', amount: 900, jar: 'spend', note: 'Movie with friends' }); P('approveRequest', { id: bank.state(sam).requests[0].id, amount: 700, reply: 'Matinee price. Have fun!' });
  day(1); L('send', { to: maya.id, amount: 200, jar: 'spend', note: 'Took out my trash' });
  at = null; bank.catchUp();
  const chores = bank.state(sam).chores;
  bank.act(ada, 'finishChore', chores.find((c) => c.title === 'Make bed' && c.status === 'todo'));
  M('request', { kind: 'earned', amount: 4000, jar: lawn, note: 'Shoveled two driveways' });
  L('send', { to: maya.id, amount: 1200, jar: 'spend', note: 'Her old skateboard' });
  L('request', { kind: 'back', amount: 650, jar: 'spend', note: 'Lunch on the field trip' });
  bank.act(maya, 'askFor', { people: [leo.id], amount: 450, note: 'Your half of the pizza' });
  bank.act(leo, 'thank', { grp: bank.state(leo).log.find((g) => g.note === 'Popcorn sale').grp });
  return { bank, people: [sam, maya, leo, ada] };
}

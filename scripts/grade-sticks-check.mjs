/*
 * Setting somebody's level has to stick.
 *
 * An exec reported that grading a player "glitches a bit" — you tap a
 * level and it goes back to what it was. The cause: a grade was written
 * to state.players[deviceId], the device the sign-up was made on, while
 * every read goes through playerByIdentity, which matches on email. Those
 * are the same record only when the person registered on that device and
 * has exactly one record.
 *
 * Eighteen of the club's emails have two records. So the write landed on
 * the empty duplicate, the sheet re-read the other one, and the button
 * snapped back. And grading a friend somebody brought never stuck at all:
 * nothing exists for that device, so the write made a new record with no
 * email, which nothing can look up again.
 *
 * Both cases here, plus the pass, which was written the same way.
 */
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';

const KEY = 'crsc-demo-v7';
const d = new Date();
d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7) + 7);
const DATE = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const su = (id, name, email, deviceId, order) => ({
  id, listId: 'v1', name, email, phone: '', insta: '', photo: '',
  deviceId, method: 'etransfer', paid: false, checkedIn: false,
  team: null, order, createdAt: order,
});

const fixture = {
  settings: { signupOpenDaysBefore: 30 },
  removals: [], payments: [], log: [], refunds: [],
  players: {
    // Two records, one email. This is the club's real shape: a second
    // record appears when somebody signs up again from another phone.
    // The one carrying the level is NOT the one their sign-up points at.
    dup_old: { deviceId: 'dup_old', name: 'Lance Racine', email: 'lance@x.com', level: 40 },
    dup_new: { deviceId: 'dup_new', name: 'Lance Racine', email: 'lance@x.com' },
    // A pass holder whose sign-up came from a second device.
    pass_a: { deviceId: 'pass_a', name: 'Theo Gob', email: 'theo@x.com', battlePass: '4h',
      passUntil: '2099-01-01',
      passLists: [{ sport: 'volleyball', sessionId: 's1', label: 'Advanced' }] },
    pass_b: { deviceId: 'pass_b', name: 'Theo Gob', email: 'theo@x.com' },
  },
  events: [{
    id: 'ev', title: 'S', date: DATE, status: 'open', location: 'X',
    sessions: [{ id: 's1', label: '5:30 - 7:30 PM' }],
    lists: [{ id: 'v1', sessionId: 's1', sport: 'volleyball', label: 'Advanced', cap: 20, level: 20, priceE: 8, priceC: 10, teamCount: 0 }],
    bundles: [], createdAt: 1,
  }],
  signups: { ev: [
    su('su-dup', 'Lance Racine', 'lance@x.com', 'dup_new', 1),
    // Brought by a friend: the device has no player record at all.
    { ...su('su-friend', 'Nina Brought', 'nina@x.com', 'friend:nina@x.com', 2), addedBy: 'Lance Racine' },
    su('su-pass', 'Theo Gob', 'theo@x.com', 'pass_b', 3),
  ] },
};

const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const pg = await b.newPage();
const errs = []; pg.on('pageerror', e => errs.push(e.message));
await pg.route('**/firebase-config.js', r => r.fulfill({ contentType: 'application/javascript', body: 'window.FIREBASE_CONFIG=null;window.MAILER=null;' }));
await pg.addInitScript(({ KEY, fixture }) => {
  if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, JSON.stringify(fixture));
  localStorage.setItem('crsc-device-id', 'dExec');
  localStorage.setItem('crsc-profile', JSON.stringify({ name: 'Juan', email: 'juan@x.com', deviceId: 'dExec' }));
  sessionStorage.setItem('crsc-exec', '1');
}, { KEY, fixture });

await pg.goto('http://localhost:8099/#/event/ev', { waitUntil: 'networkidle' });
await pg.waitForTimeout(1500);

const fail = [];

/* Grade somebody from their row, by the level's name, and read back both
 * what the screen says and what the database holds. */
async function grade(signupId, levelName) {
  await pg.evaluate(id => document.querySelector(`[data-signup="${id}"]`)?.click(), signupId);
  await pg.waitForTimeout(500);
  const before = await pg.evaluate(() =>
    [...document.querySelectorAll('#pa-level button')].find(b => b.className.includes('btn-exec'))?.textContent.trim() || '(none)');
  await pg.evaluate(n => document.querySelector(`#pa-level [title="${n}"]`)?.click(), levelName);
  await pg.waitForTimeout(700);
  // What the sheet shows now, after it re-read the player.
  const shown = await pg.evaluate(() =>
    [...document.querySelectorAll('#pa-level button')].find(b => b.className.includes('btn-exec'))?.textContent.trim() || '(none)');
  await pg.evaluate(() => document.querySelector('.modal-overlay [data-close], #pa-done')?.click());
  await pg.waitForTimeout(300);
  // And what is actually on record for that person, by email.
  const stored = await pg.evaluate(({ K, id }) => {
    const db = JSON.parse(localStorage.getItem(K));
    const s = (db.signups.ev || []).find(x => x.id === id);
    const mail = (s.email || '').toLowerCase();
    return Object.values(db.players || {})
      .filter(p => (p.email || '').toLowerCase() === mail)
      .map(p => ({ deviceId: p.deviceId, level: p.level ?? null }));
  }, { K: KEY, id: signupId });
  return { before, shown, stored };
}

console.log('a player with two records, graded from their row:');
let r = await grade('su-dup', 'Advanced +');
console.log('    was showing      :', r.before);
console.log('    shows after tap  :', r.shown);
console.log('    on record        :', JSON.stringify(r.stored));
if (r.shown !== 'ADV+') fail.push(`the level snapped back to ${r.shown} instead of staying ADV+`);
if (!r.stored.some(x => x.level === 30)) fail.push('no record for that email carries the new level');
if (r.stored.filter(x => x.level !== null).length > 1) {
  fail.push('the level was written to one record while another keeps the old one');
}

console.log('somebody brought as a friend, with no record of their own:');
r = await grade('su-friend', 'Intermediate');
console.log('    shows after tap  :', r.shown);
console.log('    on record        :', JSON.stringify(r.stored));
if (r.shown !== 'INT') fail.push(`the friend's level shows as ${r.shown}, not INT`);
if (!r.stored.some(x => x.level === 10)) {
  fail.push('the friend’s level is not findable by their email afterwards');
}

/* A pass holder whose sign-up points at their second record: grading them
 * must not cost them the spot their pass holds. */
console.log('a pass holder graded from their second device:');
const heldBefore = await pg.evaluate(K => {
  const db = JSON.parse(localStorage.getItem(K));
  return Object.values(db.players).filter(p => (p.email || '') === 'theo@x.com')
    .reduce((n, p) => n + (p.passLists || []).length, 0);
}, KEY);
r = await grade('su-pass', 'Adv + Mixed');
const heldAfter = await pg.evaluate(K => {
  const db = JSON.parse(localStorage.getItem(K));
  return Object.values(db.players).filter(p => (p.email || '') === 'theo@x.com')
    .reduce((n, p) => n + (p.passLists || []).length, 0);
}, KEY);
console.log('    shows after tap  :', r.shown);
console.log('    held spots       :', heldBefore, '->', heldAfter);
if (r.shown !== 'ADV+ MIX') fail.push(`the pass holder's level shows as ${r.shown}`);
if (heldAfter < heldBefore) fail.push('grading a pass holder dropped the spot their pass holds');

if (errs.length) { console.log('page errors:'); errs.forEach(e => console.log('   ', e)); fail.push(errs.length + ' page error(s)'); }

await b.close();
if (fail.length) {
  console.log('\nFAIL');
  fail.forEach(f => console.log('  -', f));
  process.exit(1);
}
console.log('\nPASS — a grade lands on the record the app reads back.');

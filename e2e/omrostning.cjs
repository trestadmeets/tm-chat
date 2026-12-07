// Anonyma, krypterade omröstningar.
// Admin skapar en omröstning i Fordonsfrågor. Erik, Johan och admin röstar. Alla ser samma resultat,
// rösten skickas utan cookie, och varken Synapse eller API-databasen har frågan, alternativen eller valen i klartext.
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, SYNAPSE_DB_URL, env, shot } = require('./common.cjs');
const S = shot('omrostning-');
const log = (...a) => console.log(...a);
const fail = (m) => { throw new Error(m); };

/** TOTP (SHA1, 6 siffror, 30 s) – samma som en autentiseringsapp. */
function totp(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

async function login(browser, username, mfa = false) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  pages[username] = page;
  page.errors = [];
  page.logs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') page.logs.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/logga-in'));
  if (mfa) {
    await page.goto(`${BASE}/installningar/sakerhet`);
    await page.getByRole('button', { name: 'Aktivera tvåstegsverifiering' }).click();
    const secret = (await page.getByText(/^Nyckel:/).textContent()).replace('Nyckel:', '').trim();
    await page.getByLabel('Kod från appen').fill(totp(secret));
    await page.getByRole('button', { name: 'Aktivera', exact: true }).click();
    await page.getByText('Aktiverad.').first().waitFor();
    await page.goto(`${BASE}/`);
  }
  await page.getByRole('link', { name: /Fordonsfrågor/ }).click();
  await page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  return page;
}
const card = (page, q) => page.getByTestId('omrostning').filter({ hasText: q }).last();
async function vote(page, q, option) {
  const c = card(page, q);
  await c.waitFor({ timeout: 30000 });
  await c.getByRole('radio', { name: option }).check();
  await c.getByRole('button', { name: 'Rösta' }).click();
  // Ett felklick räcker inte: rösten måste bekräftas.
  await c.getByRole('alertdialog').getByText(option).waitFor();
  if (await c.getByText('Du har röstat').count()) fail('Rösten skickades utan bekräftelse');
  await c.getByRole('button', { name: 'Bekräfta röst' }).click();
  await c.getByText('Du har röstat').waitFor({ timeout: 30000 });
}

let pages = {};
(async () => {
  const t = Date.now();
  const question = `Vilken kväll kör vi ${t}?`;
  const options = [`Torsdag ${t}`, `Fredag ${t}`, `Lördag ${t}`];
  const browser = await chromium.launch();
  const sdb = postgres(SYNAPSE_DB_URL, { max: 1, onnotice: () => {} });
  const adb = postgres(env.DATABASE_ADMIN_URL.replace(/\/[^/]*$/, '/trestad_dev'), { max: 1, onnotice: () => {} });
  const [admin, erik, johan] = await Promise.all([login(browser, 'admin', true), login(browser, 'erik'), login(browser, 'johan')]);

  // Rösterna ska skickas utan cookie.
  const ballotRequests = [];
  for (const p of [admin, erik, johan]) {
    p.on('request', async (r) => {
      if (r.method() === 'POST' && /\/api\/polls\/[^/]+\/ballots$/.test(r.url())) ballotRequests.push(await r.allHeaders());
    });
  }

  // ── Bara administratörer kan skapa omröstningar ──
  if (await erik.getByRole('button', { name: 'Skapa omröstning' }).count()) fail('Erik kan skapa omröstningar');
  await admin.getByRole('button', { name: 'Skapa omröstning' }).click();
  await admin.getByLabel('Fråga').fill(question);
  await admin.getByRole('textbox', { name: 'Alternativ 1' }).fill(options[0]);
  await admin.getByRole('textbox', { name: 'Alternativ 2' }).fill(options[1]);
  await admin.getByRole('button', { name: 'Lägg till alternativ' }).click();
  await admin.getByRole('textbox', { name: 'Alternativ 3' }).fill(options[2]);
  await admin.screenshot({ path: S + '01-skapa.png' });
  await admin.getByRole('dialog').getByRole('button', { name: 'Skapa omröstning' }).click();
  await card(admin, question).waitFor({ timeout: 30000 });
  log('Admin skapar omröstning, förare kan inte: OK');

  // ── Röster ──
  await card(erik, question).waitFor({ timeout: 30000 });
  // Avbryt: inget skickas, och man kan välja om.
  await card(erik, question).getByRole('radio', { name: options[0] }).check();
  await card(erik, question).getByRole('button', { name: 'Rösta' }).click();
  await erik.screenshot({ path: S + '02-bekrafta.png' });
  await card(erik, question).getByRole('alertdialog').getByRole('button', { name: 'Avbryt' }).click();
  if (ballotRequests.length) fail('En röst skickades trots att den avbröts');
  log('Rösten måste bekräftas, och avbryt skickar inget: OK');
  await Promise.all([vote(erik, question, options[1]), vote(johan, question, options[1]), vote(admin, question, options[2])]);
  for (const p of [admin, erik, johan]) {
    await card(p, question).getByTestId('omrostning-antal').filter({ hasText: '3 röster' }).waitFor({ timeout: 30000 });
  }
  const results = card(erik, question).getByRole('list', { name: 'Resultat' });
  await results.getByText('67 %').waitFor({ timeout: 15000 });
  await results.getByText('33 %').waitFor();
  await erik.screenshot({ path: S + '03-resultat.png' });
  if (ballotRequests.length !== 3) fail(`Förväntade tre röster, såg ${ballotRequests.length}`);
  for (const h of ballotRequests) {
    if (h.cookie) fail('En röst skickades med cookie');
    if (h['x-csrf-token']) fail('En röst skickades med CSRF-token');
  }
  log('Tre röster, rösterna skickades utan cookie, alla ser samma resultat: OK');

  // ── Servern har ingen klartext ──
  const [poll] = await adb`SELECT id FROM polls ORDER BY created_at DESC LIMIT 1`;
  const ballots = await adb`SELECT * FROM poll_ballots WHERE poll_id = ${poll.id}`;
  if (ballots.length !== 3) fail(`Databasen har ${ballots.length} röster`);
  for (const b of ballots) if (Object.keys(b).sort().join() !== 'ciphertext,iv,poll_id,token_hash') fail(`Rösten har fälten ${Object.keys(b)}`);
  const dump = JSON.stringify(await adb`SELECT * FROM polls WHERE id = ${poll.id}`) + JSON.stringify(ballots)
    + JSON.stringify(await adb`SELECT * FROM audit_log WHERE after->>'pollId' = ${poll.id}`);
  for (const s of [question, ...options]) if (dump.includes(s)) fail(`API-databasen har klartext: ${s}`);
  for (const s of [question, ...options]) {
    const [ev] = await sdb`SELECT 1 FROM event_json WHERE json LIKE ${'%' + s + '%'} LIMIT 1`;
    if (ev) fail(`Synapse har klartext: ${s}`);
  }
  log('Ingen klartext i API-databasen eller Synapse, rösterna har ingen användare: OK');

  // ── Admin avslutar ──
  await card(admin, question).getByRole('button', { name: 'Avsluta' }).click();
  await card(erik, question).getByText('Stängd').waitFor({ timeout: 30000 });
  await erik.screenshot({ path: S + '04-stangd.png' });
  log('Admin avslutar, alla ser att den är stängd: OK');

  for (const p of [admin, erik, johan]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await sdb.end(); await adb.end();
  await browser.close();
  log('KLART');
})().catch(async (e) => {
  console.error(e);
  for (const [n, p] of Object.entries(pages)) await p.screenshot({ path: S + `fel-${n}.png` }).catch(() => {});
  process.exit(1);
});

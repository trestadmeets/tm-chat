// Fas 4: Kvällslistan och säsongslistan.
// Admin skapar en kväll och en säsong och lägger till Erik och Sara. Erik ser inte listsidorna,
// och Johan (bara BAS) ser inga listor. Ändringar syns direkt hos andra. Den interna anteckningen
// finns inte i klartext i databasen.
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, env, shot } = require('./common.cjs');
const S = shot('listor-');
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
  }
  return page;
}

let pages = {};
(async () => {
  const t = Date.now();
  const title = `Hamnkväll ${t}`;
  const browser = await chromium.launch();
  const db = postgres(env.DATABASE_ADMIN_URL.replace(/\/[^/]*$/, '/trestad_dev'), { max: 1, onnotice: () => {} });
  const [admin, erik, johan] = await Promise.all([login(browser, 'admin', true), login(browser, 'erik'), login(browser, 'johan')]);

  // ── Johan (BAS) ser inga listor ──
  await johan.goto(`${BASE}/`);
  await johan.getByRole('navigation', { name: 'Huvudmeny' }).waitFor();
  if (await johan.getByRole('link', { name: 'Listor' }).count()) fail('BAS ser listorna');
  await johan.goto(`${BASE}/listor`);
  await johan.getByText('Du har inte tillgång till någon lista.').waitFor();
  log('BAS ser inga listor: OK');

  // ── Admin skapar en kväll ──
  await admin.goto(`${BASE}/listor/kvallar`);
  await admin.getByRole('button', { name: 'Ny kväll' }).click();
  const date = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  await admin.getByLabel('Datum').fill(date);
  await admin.getByLabel('Titel').fill(title);
  await admin.getByLabel('Beskrivning (valfritt)').fill('Samling vid hamnen.');
  await admin.getByLabel('Intern anteckning (valfritt)').fill(`Hemlig nyckelkod ${t}`);
  await admin.getByRole('button', { name: 'Skapa kväll' }).click();
  await admin.waitForSelector(`h1:has-text("${title}")`);
  const eveningUrl = admin.url();

  // Lägg till Erik som förare. Admin finns inte själv i listan att välja från.
  await admin.getByRole('button', { name: 'Lägg till' }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByPlaceholder('Sök på alias').fill('utveckl');
  await dialog.getByText('Ingen träff.').waitFor();
  await dialog.getByPlaceholder('Sök på alias').fill('natt');
  await dialog.getByRole('button', { name: /Nattugglan/ }).click();
  await admin.getByRole('region', { name: 'Förare' }).getByText('Nattugglan').waitFor();
  // Johan har ingen förarroll: kan bara bli deltagare.
  await admin.getByRole('button', { name: 'Lägg till' }).click();
  await dialog.getByPlaceholder('Sök på alias').fill('avgas');
  if (await dialog.getByRole('button', { name: /Avgasröret/ }).isEnabled()) fail('BAS kan läggas till som förare');
  await dialog.getByRole('combobox', { name: 'Roll på kvällen' }).selectOption('deltagare');
  await dialog.getByRole('button', { name: /Avgasröret/ }).click();
  await admin.getByRole('region', { name: 'Deltagare' }).getByText('Avgasröret').waitFor();
  await admin.screenshot({ path: S + '01-kvall-admin.png' });
  log('Admin skapar kväll, lägger till förare och deltagare, kan inte välja sig själv: OK');

  // ── Kvällssidorna är för administratörer. KVÄLLSLISTA ger bara infokanalen (race hubben). ──
  await erik.goto(`${BASE}/listor`);
  await erik.getByText('Du har inte tillgång till någon lista.', { exact: false }).waitFor();
  if (await erik.getByRole('link', { name: 'Listor' }).count()) fail('Erik ser Listor i menyn');
  if (await erik.getByRole('link', { name: 'Kvällar' }).count()) fail('Erik ser fliken Kvällar');
  await erik.goto(eveningUrl);
  await erik.getByText('Kvällen finns inte, eller så har du inte tillgång till kvällslistan.').waitFor();
  if (await erik.getByText(`Hemlig nyckelkod ${t}`).count()) fail('Erik ser den interna anteckningen');
  log('Erik (förare med KVÄLLSLISTA) ser inte kvällssidorna: OK');

  // ── Säsong ──
  await admin.goto(`${BASE}/listor/sasonger`);
  await admin.getByRole('button', { name: 'Ny säsong' }).click();
  await admin.getByLabel('Namn').fill(`Säsong ${t}`);
  await admin.getByRole('button', { name: 'Skapa säsong' }).click();
  await admin.waitForSelector(`h1:has-text("Säsong ${t}")`);
  await admin.getByRole('button', { name: 'Lägg till' }).click();
  await admin.getByRole('dialog').getByPlaceholder('Sök på alias').fill('natt');
  await admin.getByRole('dialog').getByRole('button', { name: /Nattugglan/ }).click();
  await admin.getByRole('list', { name: 'Deltagare' }).getByText('Nattugglan').waitFor();
  await admin.getByRole('button', { name: 'Visa historik' }).click();
  await admin.getByText(/Utvecklingsadmin lade till Nattugglan/).waitFor();
  await admin.screenshot({ path: S + '03-sasong.png' });
  log('Admin skapar säsong, lägger till Erik, historiken visar det: OK');

  // ── Databasen: ingen klartext ──
  const dump = JSON.stringify(await db`SELECT internal_note_enc::text FROM evenings`)
    + JSON.stringify(await db`SELECT after::text FROM audit_log WHERE action LIKE 'kvall.%'`);
  for (const s of [`Hemlig nyckelkod ${t}`]) {
    if (dump.includes(s) || dump.includes(Buffer.from(s).toString('hex'))) fail(`Klartext i databasen: ${s}`);
  }
  log('Den interna anteckningen är krypterad i databasen: OK');

  for (const p of [admin, erik, johan]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await db.end();
  await browser.close();
  log('KLART');
})().catch(async (e) => {
  console.error(e);
  for (const [n, p] of Object.entries(pages)) await p.screenshot({ path: S + `fel-${n}.png` }).catch(() => {});
  process.exit(1);
});

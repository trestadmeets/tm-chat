// Fas 4: Kvällslistan, säsongslistan och förarregistret.
// Admin skapar en kväll och en säsong, lägger till Erik och Sara, och lägger in Erik i förarregistret.
// Erik ser listorna och sin egen förarprofil men kan inte ändra något. Johan (bara BAS) ser inga listor.
// Ändringar syns direkt hos andra. Registreringsnumret finns inte i klartext i databasen.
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
  const plate = `XYZ${String(t).slice(-3)}`;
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
  await dialog.getByRole('combobox', { name: 'Roll på kvällen' }).selectOption('forare');
  await dialog.getByPlaceholder('Sök på alias').fill('natt');
  await dialog.getByRole('button', { name: /Nattugglan/ }).click();
  await admin.getByRole('region', { name: 'Förare' }).getByText('Nattugglan').waitFor();
  // Johan har ingen förarroll: kan bara bli publik (har köpt kvällen).
  await admin.getByRole('button', { name: 'Lägg till' }).click();
  await dialog.getByPlaceholder('Sök på alias').fill('avgas');
  if ((await dialog.getByRole('combobox', { name: 'Roll på kvällen' }).inputValue()) !== 'publik') fail('Publik är inte förvalt');
  await dialog.getByRole('combobox', { name: 'Roll på kvällen' }).selectOption('forare');
  if (await dialog.getByRole('button', { name: /Avgasröret/ }).isEnabled()) fail('BAS kan läggas till som förare');
  await dialog.getByRole('combobox', { name: 'Roll på kvällen' }).selectOption('publik');
  await dialog.getByRole('button', { name: /Avgasröret/ }).click();
  await admin.getByRole('region', { name: 'Publik' }).getByText('Avgasröret').waitFor();
  await admin.screenshot({ path: S + '01-kvall-admin.png' });
  log('Admin skapar kväll, lägger till förare och publik, kan inte välja sig själv: OK');

  // ── Erik ser kvällen men inga administratörsverktyg och ingen intern anteckning ──
  await erik.goto(`${BASE}/listor`);
  await erik.waitForURL(/\/listor\/kvallar/);
  await erik.getByRole('link', { name: new RegExp(title) }).click();
  await erik.waitForSelector(`h1:has-text("${title}")`);
  await erik.getByRole('region', { name: 'Förare' }).getByText('Nattugglan').waitFor();
  if (await erik.getByRole('button', { name: 'Lägg till' }).count()) fail('Erik kan lägga till');
  if (await erik.getByText(`Hemlig nyckelkod ${t}`).count()) fail('Erik ser den interna anteckningen');
  // Live: admin bekräftar kvällen, Erik ser det utan att ladda om.
  await admin.getByRole('combobox', { name: 'Kvällens status' }).selectOption('bekraftad');
  await erik.locator('header').getByText('Bekräftad').waitFor({ timeout: 15000 });
  await erik.screenshot({ path: S + '02-kvall-forare.png' });
  log('Erik ser kvällen, inga verktyg, ingen intern anteckning, ändringar syns live: OK');

  // ── Platsinfo: förarna först, publiken efter fördröjningen ──
  const place = `Industrigatan ${t % 1000}, infart från baksidan`;
  await admin.goto(eveningUrl);
  await admin.locator('#ny-platsinfo').fill(place);
  await admin.getByRole('combobox', { name: /Publiken får den/ }).selectOption('60');
  await admin.getByRole('button', { name: 'Skicka till förarna' }).click();
  await admin.getByRole('button', { name: 'Släpp till publiken nu' }).waitFor();

  await erik.goto(`${BASE}/`);
  await erik.getByRole('link', { name: /Förarlista/ }).first().click();
  await erik.getByRole('region', { name: 'Platsinfo' }).getByText(place).waitFor({ timeout: 15000 });
  await erik.screenshot({ path: S + '02b-platsinfo-forare.png' });

  await johan.goto(`${BASE}/`);
  await johan.getByRole('link', { name: /Kvällslista/ }).first().click();
  const johanInfo = johan.getByRole('region', { name: 'Platsinfo' });
  await johanInfo.getByText(/Ingen platsinfo just nu/).waitFor({ timeout: 15000 });
  if (await johanInfo.getByText(place).count()) fail('Publiken ser platsinfon före förarna');
  if (await johan.getByRole('link', { name: /Förarlista/ }).count()) fail('Publiken ser Förarlista');
  log('Platsinfo går direkt till förarna, publiken ser den inte än: OK');

  await admin.getByRole('button', { name: 'Släpp till publiken nu' }).click();
  await admin.getByText('Publiken ser den.').waitFor();
  await johanInfo.getByText(place).waitFor({ timeout: 20000 });
  await johan.screenshot({ path: S + '02c-platsinfo-publik.png' });
  log('Admin släpper platsinfon tidigare, publiken ser den live: OK');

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

  // ── Förarregistret ──
  await admin.goto(`${BASE}/listor/forare`);
  await admin.getByRole('button', { name: 'Lägg till förare' }).click();
  await admin.getByRole('dialog').getByPlaceholder('Sök på alias').fill('natt');
  await admin.getByRole('dialog').getByRole('button', { name: /Nattugglan/ }).click();
  await admin.getByLabel('Bilmärke').fill('Volvo');
  await admin.getByLabel('Modell').fill('242');
  await admin.getByLabel('Registreringsnummer (valfritt)').fill(plate);
  await admin.getByLabel('Kontaktuppgifter (valfritt)').fill('070-000 00 00');
  await admin.getByRole('button', { name: 'Lägg till förare', exact: true }).last().click();
  await admin.getByRole('cell', { name: plate }).waitFor({ timeout: 15000 });
  await admin.getByRole('link', { name: /Nattugglan/ }).click();
  await admin.getByLabel('Ny anteckning').fill(`Bra förare ${t}`);
  await admin.getByRole('button', { name: 'Spara anteckning' }).click();
  await admin.getByText(`Bra förare ${t}`).waitFor();
  await admin.screenshot({ path: S + '04-forare-admin.png' });

  // Erik: sin egen profil med sitt registreringsnummer, men registret utan andras.
  await erik.goto(`${BASE}/listor/forare`);
  const mine = erik.getByRole('region', { name: 'Min förarprofil' });
  await mine.getByText(plate).waitFor({ timeout: 15000 });
  if (await erik.getByRole('columnheader', { name: /Reg/ }).count()) fail('Erik ser registreringsnummer i registret');
  if (await erik.getByRole('button', { name: 'Lägg till förare' }).count()) fail('Erik kan lägga till förare');
  await erik.getByRole('link', { name: /Nattugglan/ }).click();
  await erik.waitForSelector('h1:has-text("Nattugglan")');
  await erik.locator('header').getByText('Volvo 242').waitFor();
  if (await erik.getByText(`Bra förare ${t}`).count()) fail('Erik ser interna anteckningar');
  if (await erik.getByRole('button', { name: 'Ändra' }).count()) fail('Erik kan ändra sin profil');
  await erik.goto(`${BASE}/listor/forare`);
  await erik.getByRole('region', { name: 'Min förarprofil' }).getByText(plate).waitFor();
  await erik.getByRole('table').waitFor();
  await erik.screenshot({ path: S + '05-forare-erik.png' });
  log('Erik ser sin profil, inte andras känsliga uppgifter eller anteckningar, och kan inte ändra: OK');

  // ── Databasen: ingen klartext ──
  const dump = JSON.stringify(await db`SELECT reg_number_enc::text, contact_enc::text FROM driver_profiles`)
    + JSON.stringify(await db`SELECT body_enc::text FROM driver_notes`) + JSON.stringify(await db`SELECT internal_note_enc::text FROM evenings`)
    + JSON.stringify(await db`SELECT after::text FROM audit_log WHERE action LIKE 'forare.%' OR action LIKE 'kvall.%'`);
  const ann = JSON.stringify(await db`SELECT body_enc::text FROM evening_announcements`)
    + JSON.stringify(await db`SELECT after::text FROM audit_log WHERE action LIKE 'kvall.platsinfo%'`);
  if (ann.includes(place) || ann.includes(Buffer.from(place).toString('hex'))) fail('Platsinfo i klartext i databasen');
  for (const s of [plate, '070-000', `Bra förare ${t}`, `Hemlig nyckelkod ${t}`]) {
    if (dump.includes(s) || dump.includes(Buffer.from(s).toString('hex'))) fail(`Klartext i databasen: ${s}`);
  }
  log('Registreringsnummer, kontakt och anteckningar är krypterade i databasen: OK');

  for (const p of [admin, erik, johan]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await db.end();
  await browser.close();
  log('KLART');
})().catch(async (e) => {
  console.error(e);
  for (const [n, p] of Object.entries(pages)) await p.screenshot({ path: S + `fel-${n}.png` }).catch(() => {});
  process.exit(1);
});

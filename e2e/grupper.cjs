// Offentliga grupper och gruppbild.
// Admin skapar en offentlig grupp och väljer gruppbild (bara administratörer skapar grupper). Johan (bara BAS) hittar den och går med själv.
// Erik (förare) får inte skapa offentliga grupper. Johan ser inte det som skrevs innan han gick med.
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { BASE, shot } = require('./common.cjs');
const S = shot('grupper-');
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
const row = (page, text) => page.locator('[data-event-id]').filter({ hasText: text }).last();
async function send(page, text) {
  await page.locator('textarea#meddelande').fill(text);
  await page.keyboard.press('Enter');
  await row(page, text).waitFor({ timeout: 30000 });
}

(async () => {
  const t = Date.now();
  const browser = await chromium.launch();
  // Bara administratörer skapar grupper. "ali" här är utvecklingsadministratören.
  const [ali, johan, erik] = await Promise.all([login(browser, 'admin', true), login(browser, 'johan'), login(browser, 'erik')]);

  // ── Erik (förare) kan inte skapa grupper, bara skicka direktmeddelanden ──
  await erik.getByRole('button', { name: 'Nytt meddelande' }).click();
  await erik.getByRole('tab', { name: 'Direktmeddelande' }).waitFor();
  if (await erik.getByRole('tab', { name: 'Ny grupp' }).count()) fail('Erik kan skapa grupper');
  await erik.keyboard.press('Escape');
  log('Bara administratörer kan skapa grupper: OK');

  // ── Admin skapar en offentlig grupp utan medlemmar ──
  await ali.getByRole('button', { name: 'Nytt meddelande' }).click();
  await ali.getByRole('tab', { name: 'Ny grupp' }).click();
  await ali.getByLabel('Gruppens namn').fill('Kvällsrundan');
  await ali.getByLabel('Beskrivning (valfritt)').fill('Alla som kör på torsdagar.');
  await ali.getByText('Offentlig', { exact: true }).click();
  await ali.screenshot({ path: S + '01-skapa.png' });
  await ali.getByRole('button', { name: 'Skapa grupp' }).click();
  await ali.waitForSelector('h1:has-text("Kvällsrundan")');
  const early = `Innan någon gick med ${t}`;
  await send(ali, early);

  // Gruppbild
  await ali.getByRole('button', { name: 'Gruppen' }).click();
  await ali.getByRole('radio', { name: 'Symbol 🏁' }).click();
  await ali.getByRole('radio', { name: 'Färg Blå' }).click();
  await ali.getByRole('radio', { name: 'Färg Blå', checked: true }).waitFor();
  await ali.getByRole('radio', { name: 'Symbol 🏁', checked: true }).waitFor();
  await ali.screenshot({ path: S + '02-gruppbild.png' });
  await ali.keyboard.press('Escape');
  log('Admin skapar offentlig grupp och väljer gruppbild: OK');

  // ── Johan hittar gruppen och går med ──
  await johan.getByRole('button', { name: 'Nytt meddelande' }).click();
  await johan.getByRole('tab', { name: 'Hitta grupper' }).click();
  const list = johan.getByRole('list', { name: 'Offentliga grupper' });
  await list.getByText('Kvällsrundan').waitFor({ timeout: 20000 });
  await list.getByText('1 medlem. Alla som kör på torsdagar.').waitFor();
  await johan.screenshot({ path: S + '03-hitta.png' });
  await johan.getByRole('button', { name: 'Gå med i Kvällsrundan' }).click();
  await johan.waitForSelector('h1:has-text("Kvällsrundan")', { timeout: 30000 });
  await johan.locator('textarea#meddelande').waitFor({ timeout: 60000 });
  const hello = `Hej från Johan ${t}`;
  await send(johan, hello);
  await row(ali, hello).waitFor({ timeout: 30000 });
  if (await johan.getByText(early).count()) fail('Johan ser meddelanden från innan han gick med');
  log('Johan går med själv, chattar, och ser inte äldre historik: OK');

  // Johan är medlem men inte ägare: ingen gruppbild att välja, inga ändringar
  await johan.getByRole('button', { name: 'Gruppen' }).click();
  await johan.getByText('Bara gruppens ägare kan ändra namn och medlemmar.').waitFor();
  if (await johan.getByRole('radiogroup', { name: 'Symbol' }).count()) fail('Medlem kan ändra gruppbilden');
  if (await johan.getByText('Vem kan gå med?').count()) fail('Medlem kan ändra synligheten');
  await johan.keyboard.press('Escape');
  await johan.screenshot({ path: S + '04-medlem.png' });
  log('Medlem kan inte ändra gruppen: OK');

  // ── Ali gör gruppen privat: den försvinner från Hitta grupper ──
  await ali.getByRole('button', { name: 'Gruppen' }).click();
  await ali.getByText('Privat', { exact: true }).click();
  await ali.getByRole('dialog').getByText('Offentlig').first().waitFor();
  await ali.keyboard.press('Escape');
  await ali.locator('header').getByText('Offentlig').waitFor({ state: 'detached', timeout: 15000 });
  await erik.getByRole('button', { name: 'Nytt meddelande' }).click();
  await erik.getByRole('tab', { name: 'Hitta grupper' }).click();
  await erik.getByText('Det finns inga offentliga grupper än.').waitFor({ timeout: 15000 });
  log('Privat grupp syns inte längre för andra: OK');

  for (const p of [ali, johan, erik]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await browser.close();
  log('KLART');
})().catch((e) => { console.error(e); process.exit(1); });

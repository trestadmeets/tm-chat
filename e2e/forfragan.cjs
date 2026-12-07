// Meddelandeförfrågningar och meddelanden till någon som ännu inte har aktiverat krypterad chatt.
//
// 1. Erik skriver till Stina, som aldrig har loggat in. Meddelandet väntar hos Erik (det skulle
//    annars inte gå att läsa), och skickas när Stina har skapat sin återställningsnyckel.
// 2. Stina ser förfrågan med Eriks meddelande, godkänner, och de skriver till varandra.
// 3. Erik skriver till Kalle, som avböjer: samtalet försvinner för båda.
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, SYNAPSE_DB_URL, shot } = require('./common.cjs');
const S = shot('forfragan-');
const log = (...a) => console.log(...a);
const fail = (m) => { throw new Error(m); };

async function login(browser, username) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL(`${BASE}/`);
  return page;
}
/** Första gången i chatten: skapa återställningsnyckel. */
async function setupKeys(page) {
  await page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
}
async function startDm(page, alias) {
  await page.getByRole('button', { name: 'Nytt meddelande' }).click();
  await page.getByPlaceholder('Sök på namn eller användarnamn').fill(alias);
  await page.getByRole('button', { name: new RegExp(alias) }).click();
  await page.waitForURL(/\/samtal\//);
  await page.waitForSelector(`h1:has-text("${alias}")`);
}
const sent = (page, text) => page.locator('[data-event-id^="$"]', { hasText: text });
async function write(page, text) {
  await page.locator('textarea#meddelande').fill(text);
  await page.keyboard.press('Enter');
}

(async () => {
  const browser = await chromium.launch();
  const t = Date.now();
  const first = `Hej Stina, välkommen ${t}`;

  // ── Erik skriver till Stina, som aldrig har loggat in ──
  const erik = await login(browser, 'erik');
  await erik.getByRole('link', { name: /Fordonsfrågor/ }).click();
  await setupKeys(erik);
  await erik.waitForSelector('textarea#meddelande', { timeout: 60000 });
  await startDm(erik, 'Säsongaren');
  await erik.getByTestId('vantar-pa-mottagaren').waitFor({ timeout: 30000 });
  if (await erik.getByRole('button', { name: 'Bifoga fil' }).count()) fail('Filer kan skickas innan mottagaren kan läsa dem');
  await write(erik, first);
  await erik.getByTestId('vantande').filter({ hasText: first }).waitFor();
  if (await sent(erik, first).count()) fail('Meddelandet skickades innan mottagaren kunde läsa det');
  await erik.getByText('Säsongaren har inte svarat på din meddelandeförfrågan än').waitFor();
  await erik.screenshot({ path: S + '01-vantar.png' });
  log('Meddelande till någon utan krypterad chatt väntar hos avsändaren: OK');

  // ── Stina loggar in: förfrågan, skapar nyckel, Eriks meddelande kommer fram ──
  const stina = await login(browser, 'stina');
  await stina.getByRole('list', { name: 'Meddelandeförfrågningar' }).getByRole('link', { name: /Nattugglan/ }).click({ timeout: 30000 });
  await setupKeys(stina);
  await stina.getByRole('region', { name: 'Meddelandeförfrågan' }).waitFor({ timeout: 60000 });
  await sent(erik, first).waitFor({ timeout: 60000 });
  await stina.waitForSelector(`text=${first}`, { timeout: 60000 });
  if (await stina.locator('textarea#meddelande').count()) fail('Mottagaren kan skriva innan förfrågan är godkänd');
  await stina.screenshot({ path: S + '02-forfragan.png' });
  log('Mottagaren ser förfrågan med det första meddelandet, krypterat: OK');

  // ── Godkänn: samtalet fortsätter, det första meddelandet finns kvar ──
  await stina.getByRole('button', { name: 'Godkänn' }).click();
  await stina.waitForSelector('textarea#meddelande', { timeout: 30000 });
  if (await stina.getByRole('list', { name: 'Meddelandeförfrågningar' }).count()) fail('Förfrågan ligger kvar efter godkännande');
  await write(stina, `Tack Erik ${t}`);
  await erik.waitForSelector(`text=Tack Erik ${t}`, { timeout: 30000 });
  await erik.getByText('har inte svarat på din meddelandeförfrågan').waitFor({ state: 'detached', timeout: 30000 });
  await stina.waitForSelector(`text=${first}`);
  log('Godkänd förfrågan: första meddelandet finns kvar och samtalet fortsätter: OK');

  // ── Avböj: samtalet försvinner för båda ──
  const kalle = await login(browser, 'kalle');
  await kalle.getByRole('link', { name: /Fordonsfrågor/ }).click();
  await setupKeys(kalle);
  await kalle.waitForSelector('textarea#meddelande', { timeout: 60000 });
  await startDm(erik, 'Startljuset');
  await write(erik, `Vill du köpa min bil ${t}`);
  await sent(erik, `Vill du köpa min bil ${t}`).waitFor({ timeout: 60000 });
  await kalle.getByRole('list', { name: 'Meddelandeförfrågningar' }).getByRole('link', { name: /Nattugglan/ }).click({ timeout: 30000 });
  await kalle.waitForSelector(`text=Vill du köpa min bil ${t}`, { timeout: 60000 });
  await kalle.getByRole('button', { name: 'Avböj' }).click();
  await kalle.waitForURL(`${BASE}/`);
  if (await kalle.getByRole('link', { name: /Nattugglan/ }).count()) fail('Avböjt samtal finns kvar hos mottagaren');
  await erik.waitForSelector('text=Samtalet finns inte, eller så är du inte med i det längre.', { timeout: 30000 });
  if (await erik.getByRole('link', { name: /Startljuset/ }).count()) fail('Avböjt samtal finns kvar hos avsändaren');
  log('Avböjd förfrågan: samtalet försvinner för båda: OK');

  // ── Servern ser bara chiffertext ──
  const sdb = postgres(SYNAPSE_DB_URL, { max: 1, onnotice: () => {} });
  const [plain] = await sdb`SELECT count(*)::int AS n FROM event_json WHERE json LIKE ${`%${t}%`}`;
  await sdb.end();
  if (plain.n !== 0) fail('KLARTEXT PÅ SERVERN');
  log('Klartext i Synapse: 0');

  for (const [n, p] of [['erik', erik], ['stina', stina], ['kalle', kalle]]) if (p.errors.length) log(`Sidfel (${n}):`, p.errors.slice(0, 3));
  await browser.close();
  log('KLART');
})().catch((e) => { console.error('FEL:', e); process.exit(1); });

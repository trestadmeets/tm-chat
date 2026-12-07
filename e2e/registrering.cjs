// Öppen registrering: vem som helst skapar ett konto från inloggningen, utan inbjudan.
// Kontot ser bara väntevyn med sin QR-kod tills en administratör har verifierat personen.
const { chromium } = require('playwright');
const { BASE, shot } = require('./common.cjs');
const S = shot('registrering-');
const log = (...a) => console.log(...a);
const fail = (m) => { throw new Error(m); };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const n = Date.now() % 100000;

  await page.goto(`${BASE}/logga-in`);
  await page.getByRole('link', { name: 'Skapa konto' }).click();
  await page.waitForURL(`${BASE}/registrera`);
  await page.getByText('Du ser ingenting i appen förrän en administratör har träffat dig').waitFor();
  await page.getByLabel('Alias').fill(`Gruset${n}`);
  await page.getByLabel('Användarnamn').fill(`ny${n}`);
  await page.getByLabel('Lösenord', { exact: true }).fill('ett-langt-losenord-1');
  await page.getByLabel('Upprepa lösenord').fill('ett-langt-losenord-1');
  await page.screenshot({ path: S + '01-formular.png' });
  await page.getByRole('button', { name: 'Skapa konto' }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByRole('heading', { name: 'Väntar på verifiering' }).waitFor({ timeout: 15000 });
  await page.getByTestId('id-qr').waitFor();
  if (await page.getByRole('navigation', { name: 'Huvudmeny' }).count()) fail('Ett nytt konto ser menyn');
  const status = await page.evaluate(async () => (await fetch('/api/channels')).status);
  if (status !== 403) fail(`/api/channels gav ${status} för ett nytt konto`);
  await page.screenshot({ path: S + '02-vantar.png' });
  log('Nytt konto utan inbjudan: bara väntevyn med QR-koden, inga kanaler: OK');

  if (errors.length) log('Sidfel:', errors.slice(0, 3));
  await browser.close();
  log('KLART');
})().catch((e) => { console.error('FEL:', e); process.exit(1); });

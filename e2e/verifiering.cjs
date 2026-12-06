// Den som inte är verifierad på plats ser bara väntevyn med sin QR-kod – inga kanaler, inga samtal.
// När en administratör verifierar personen öppnas appen direkt, utan omladdning.
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, env, shot } = require('./common.cjs');
const S = shot('verifiering-');
const log = (...a) => console.log(...a);

(async () => {
  const browser = await chromium.launch();
  // Som administratören i databasen, i appens databas (namnet tas från DATABASE_URL).
  const adminUrl = new URL(env.DATABASE_ADMIN_URL);
  adminUrl.pathname = new URL(env.DATABASE_URL).pathname;
  const db = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const apiCalls = [];
  page.on('response', (r) => { if (r.url().includes('/api/')) apiCalls.push(`${r.status()} ${new URL(r.url()).pathname}`); });

  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill('maja');
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForSelector('text=Väntar på verifiering');
  await page.waitForSelector('text=Kontakta en administratör för verifiering på plats.');
  const img = page.getByTestId('id-qr');
  await img.waitFor();
  const code = await img.getAttribute('data-code');
  if (!/^TM1\./.test(code)) throw new Error(`Oväntad kod: ${code}`);
  await page.screenshot({ path: S + '01-vantar.png' });
  log('Väntevy med QR-kod: OK');

  // Ingenting annat finns på sidan, och inget annat har hämtats från servern.
  for (const t of ['Fordonsfrågor', 'MEDDELANDEN', 'Förarchatt']) {
    if (await page.getByText(t).count()) throw new Error(`Synligt för overifierad: ${t}`);
  }
  const forbidden = apiCalls.filter((c) => /\/(channels|conversations|matrix)/.test(c));
  if (forbidden.length) throw new Error(`Anrop som inte borde ske: ${forbidden.join(', ')}`);
  // Direkt mot API:t (som en manipulerad klient) blir det också nej.
  const direct = await page.evaluate(async () => (await fetch('/api/channels')).status);
  if (direct !== 403) throw new Error(`/api/channels gav ${direct}`);
  await page.goto(`${BASE}/samtal/00000000-0000-0000-0000-000000000000`);
  await page.waitForSelector('text=Väntar på verifiering');
  log('Inga kanaler eller samtal syns, inte heller via adressfältet eller API:t: OK');

  // En administratör verifierar på plats (här direkt i databasen, som i adminpanelen).
  await db`UPDATE user_verifications SET status = 'verifierad', changed_by = (SELECT id FROM users WHERE username = 'admin'), verified_at = now(),
           verified_by = (SELECT id FROM users WHERE username = 'admin') WHERE user_id = (SELECT id FROM users WHERE username = 'maja')`;
  await page.goto(`${BASE}/`);
  await page.waitForSelector('text=Fordonsfrågor', { timeout: 30000 });
  if (await page.getByText('Förarchatt').count()) throw new Error('Förarchatt syns utan roll');
  await page.screenshot({ path: S + '02-verifierad.png' });
  log('Efter verifiering: allmänna kanaler, inga rollkanaler: OK');

  if (errors.length) log('Sidfel:', errors.slice(0, 3));
  await db.end();
  await browser.close();
  log('KLART');
})().catch((e) => { console.error('FEL:', e); process.exit(1); });

// Krypterade bilagor: en bild med platsdata och en textfil skickas i Bilbyggen.
// Mottagaren ser bilden och kan ladda ner filen; servern har bara chiffertext utan filnamn,
// och platsdatan finns inte kvar i bilden som mottagaren får.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, SYNAPSE_DB_URL, env, shot } = require('./common.cjs');
const S = shot('bilagor-');
const log = (...a) => console.log(...a);
const fail = (m) => { throw new Error(m); };
const MEDIA_DIR = env.E2E_SYNAPSE_MEDIA_DIR || path.join(__dirname, '..', '.dev', 'synapse', 'media');

async function login(browser, username) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1, acceptDownloads: true, bypassCSP: true });
  // bypassCSP: testet läser den mottagna bilden direkt ur webbläsaren (blob:), som sidans CSP annars stoppar.
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByRole('link', { name: /Bilbyggen/ }).first().click();
  await page.waitForSelector('h1:has-text("Bilbyggen")');
  await page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  return page;
}

/** En JPEG med ett EXIF-block som innehåller en påhittad GPS-position. */
async function jpegWithGps(page, marker) {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 480;
    const g = c.getContext('2d');
    g.fillStyle = '#e8a33d'; g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#16181c'; g.fillRect(80, 80, 300, 200);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  const jpeg = Buffer.from(b64, 'base64');
  const payload = Buffer.concat([Buffer.from('Exif\0\0MM\0*\0\0\0\x08', 'binary'), Buffer.from(marker, 'ascii')]);
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, payload, jpeg.subarray(2)]);
}

(async () => {
  const started = Date.now();
  const marker = `GPS 57.7089 N 11.9746 E ${Date.now()}`;
  const secret = `Hemlig samlingsplats ${Date.now()}`;
  const browser = await chromium.launch();
  const sdb = postgres(SYNAPSE_DB_URL, { max: 1, onnotice: () => {} });
  const erik = await login(browser, 'erik');
  const sara = await login(browser, 'sara');

  // ── Bild med platsdata ──
  const jpeg = await jpegWithGps(erik, marker);
  if (!jpeg.includes(Buffer.from(marker))) fail('Testbilden saknar platsdata');
  await erik.getByTestId('filval').setInputFiles({ name: 'traffen.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await erik.getByTestId('vald-fil').getByText('Platsdata och annan metadata tas bort').waitFor();
  await erik.screenshot({ path: S + '01-vald.png' });
  await erik.getByRole('button', { name: 'Skicka fil' }).click();
  await erik.getByTestId('vald-fil').waitFor({ state: 'detached', timeout: 30000 });

  const img = sara.getByTestId('bilaga-bild').last();
  await img.waitFor({ timeout: 30000 });
  // Bilder kan inte laddas ner. Testet läser bilden som den visas (dekrypterad i webbläsaren).
  await img.click();
  if (await sara.getByRole('dialog').getByRole('button', { name: 'Ladda ner' }).count()) fail('Bilden kan laddas ner');
  const src = await img.getAttribute('src');
  const received = Buffer.from(await sara.evaluate(async (u) => [...new Uint8Array(await (await fetch(u)).arrayBuffer())], src));
  await sara.screenshot({ path: S + '02-bildvisare.png' });
  await sara.keyboard.press('Escape');
  if (received[0] !== 0xff || received[1] !== 0xd8) fail('Mottagen bild är ingen JPEG');
  if (received.includes(Buffer.from(marker))) fail('Platsdatan finns kvar i bilden');
  if (received.includes(Buffer.from('Exif'))) fail('EXIF finns kvar i bilden');
  log('Bilden kom fram, utan platsdata och EXIF, och kan inte laddas ner: OK');

  // ── Textfil ──
  await erik.getByTestId('filval').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from(secret) });
  await erik.getByRole('button', { name: 'Skicka fil' }).click();
  const card = sara.getByTestId('bilaga-fil').filter({ hasText: 'plan.txt' });
  await card.waitFor({ timeout: 30000 });
  const [download] = await Promise.all([sara.waitForEvent('download'), card.getByRole('button', { name: 'Ladda ner plan.txt' }).click()]);
  const got = fs.readFileSync(await download.path(), 'utf8');
  if (got !== secret) fail(`Fel innehåll i nedladdad fil: ${got}`);
  log('Textfilen kan laddas ner och dekrypteras: OK');

  // ── Servern: bara chiffertext, inget filnamn, ingen filtyp ──
  const rows = await sdb`SELECT media_id, media_type, upload_name, media_length FROM local_media_repository
    WHERE created_ts >= ${started - 5000} ORDER BY created_ts`;
  if (rows.length < 2) fail(`Förväntade minst två uppladdningar, fick ${rows.length}`);
  for (const r of rows) {
    if (r.upload_name) fail(`Servern känner till filnamnet ${r.upload_name}`);
    if (r.media_type !== 'application/octet-stream') fail(`Servern känner till filtypen ${r.media_type}`);
  }
  // Synapse lagrar en uppladdning som local_content/AB/CD/resten-av-id.
  const stored = rows.map((r) => path.join(MEDIA_DIR, 'local_content', r.media_id.slice(0, 2), r.media_id.slice(2, 4), r.media_id.slice(4)))
    .filter((f) => fs.existsSync(f));
  if (stored.length < rows.length) fail(`Hittade inte de lagrade filerna i ${MEDIA_DIR}`);
  for (const f of stored) {
    const bytes = fs.readFileSync(f);
    if (bytes.includes(Buffer.from(secret)) || bytes.includes(Buffer.from(marker))) fail(`Klartext i ${f}`);
    if (bytes[0] === 0xff && bytes[1] === 0xd8) fail(`Okrypterad JPEG i ${f}`);
  }
  log(`Servern har bara chiffertext (${stored.length} filer), utan filnamn och filtyp: OK`);

  // Den som inte är med i rummet kan inte läsa – ett vanligt meddelande om bilden ger bara chiffertext i databasen.
  const [ev] = await sdb`SELECT json FROM event_json WHERE json LIKE ${'%traffen%'} LIMIT 1`;
  if (ev) fail('Filnamnet finns i klartext bland Synapses händelser');
  log('Filnamnet finns inte i klartext på servern: OK');

  for (const p of [erik, sara]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await sdb.end();
  await browser.close();
  log('KLART');
})().catch((e) => { console.error(e); process.exit(1); });

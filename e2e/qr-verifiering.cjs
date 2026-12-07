// Ny enhet verifieras med QR-kod. Kameran i webbläsaren matas med en bild av den andra enhetens kod
// (Chromiums låtsaskamera läser filen först när kameran startar).
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { BASE, shot } = require('./common.cjs');
const S = shot('qr-');
const log = (...a) => console.log(...a);
const fail = (m) => { throw new Error(m); };
const CAMERA = path.join(__dirname, 'skarmbilder', 'qr-kamera.y4m');

async function login(browser, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.grantPermissions(['camera'], { origin: BASE });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill('erik');
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByRole('link', { name: /Fordonsfrågor/ }).click();
  return page;
}

/** QR-bilden (data-URL) som en Y4M-bildruta, 640×480, för låtsaskameran. */
async function writeCamera(page, dataUrl) {
  const W = 640, H = 480;
  const rgba = await page.evaluate(async ({ dataUrl, W, H }) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.imageSmoothingEnabled = false;
    g.drawImage(img, (W - 400) / 2, (H - 400) / 2, 400, 400);
    return Array.from(g.getImageData(0, 0, W, H).data);
  }, { dataUrl, W, H });
  const Y = Buffer.alloc(W * H), U = Buffer.alloc(W * H / 4), V = Buffer.alloc(W * H / 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    Y[y * W + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    if (y % 2 === 0 && x % 2 === 0) {
      const j = (y / 2) * (W / 2) + x / 2;
      U[j] = Math.round(-0.169 * r - 0.331 * g + 0.5 * b + 128);
      V[j] = Math.round(0.5 * r - 0.419 * g - 0.081 * b + 128);
    }
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
  fs.writeFileSync(CAMERA, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), frame, frame, frame]));
}

(async () => {
  fs.rmSync(CAMERA, { force: true });
  fs.writeFileSync(CAMERA, '');
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${CAMERA}`] });

  // Första enheten skapar sin återställningsnyckel.
  const first = await login(browser, { width: 1280, height: 860 });
  await first.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await first.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await first.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await first.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await first.waitForSelector('textarea#meddelande', { timeout: 60000 });
  const secret = `Före den nya enheten ${Date.now()}`;
  await first.locator('textarea#meddelande').fill(secret);
  await first.keyboard.press('Enter');

  // Andra enheten (mobil) ber om verifiering, den första godkänner.
  const second = await login(browser, { width: 390, height: 800 });
  await second.getByRole('button', { name: 'Verifiera med en annan inloggad enhet' }).click({ timeout: 60000 });
  await first.getByRole('button', { name: 'Det var jag – fortsätt' }).click({ timeout: 30000 });
  await Promise.all([first, second].map((p) => p.getByRole('button', { name: 'Jämför symboler i stället' }).waitFor({ timeout: 30000 })));

  // Den enhet som kan visa en kod visar den; den andra skannar.
  await first.waitForTimeout(1500);
  const shows = [];
  for (const p of [second, first]) if (await p.getByTestId('verifiering-qr').count()) shows.push(p);
  if (!shows.length) fail('Ingen av enheterna visar en QR-kod');
  const shower = shows[0];
  const scanner = shower === first ? second : first;
  log(`${shower === first ? 'Första' : 'Nya'} enheten visar QR-koden, ${scanner === first ? 'första' : 'nya'} enheten skannar`);
  await shower.screenshot({ path: S + '01-visar-kod.png' });
  await writeCamera(shower, await shower.getByTestId('verifiering-qr').getAttribute('src'));

  await scanner.getByRole('button', { name: 'Skanna den andra enhetens kod' }).click();
  await scanner.getByText('Koden är läst. Bekräfta på den andra enheten.').waitFor({ timeout: 30000 });
  await shower.getByText('Din andra enhet har läst QR-koden.').waitFor({ timeout: 30000 });
  await shower.screenshot({ path: S + '02-bekrafta.png' });
  await shower.getByRole('button', { name: 'Ja, det var jag' }).click();
  log('Koden skannades och bekräftades: OK');

  await second.waitForSelector('textarea#meddelande', { timeout: 60000 });
  await first.getByText('Enheten är verifierad.').waitFor({ timeout: 30000 });
  await second.waitForSelector(`text=${secret}`, { timeout: 90000 });
  await second.screenshot({ path: S + '03-verifierad.png' });
  log('Nya enheten är verifierad och läser äldre meddelanden: OK');

  for (const p of [first, second]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await browser.close();
  fs.rmSync(CAMERA, { force: true });
  log('KLART');
})().catch((e) => { console.error(e); process.exit(1); });

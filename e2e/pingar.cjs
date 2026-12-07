// Pingar och skrivskyddade kanaler.
// Bara administratörer skriver i Förarchatt, Kvällsplanering och Säsongsinformation.
// Bara administratörer kan pinga roller (@Förare) och @alla. En vanlig medlem som skriver "@alla" pingar ingen.
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { BASE, shot } = require('./common.cjs');
const S = shot('pingar-');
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
const row = (page, text) => page.locator('[data-event-id]').filter({ hasText: text }).last();
const pinged = async (page, text) => /bg-natrium\/8/.test((await row(page, text).getAttribute('class')) ?? '');
async function open(page, name) {
  await page.getByRole('link', { name: new RegExp(name) }).first().click();
  await page.waitForSelector(`h1:has-text("${name}")`);
}

let pages = {};
(async () => {
  const t = Date.now();
  const browser = await chromium.launch();
  const [admin, erik, johan] = await Promise.all([login(browser, 'admin', true), login(browser, 'erik'), login(browser, 'johan')]);

  // ── Förarchatt: Erik läser men skriver inte ──
  await open(erik, 'Förarchatt');
  await erik.getByText('Du kan läsa men inte skriva här.').waitFor({ timeout: 30000 });
  if (await erik.locator('textarea#meddelande').count()) fail('Föraren kan skriva i Förarchatt');
  // Erik har förar- och kvällslisterollen (inte säsongslistan): kanalerna heter som förut.
  for (const name of ['Förarchatt', 'Kvällsplanering']) {
    if (!(await erik.getByRole('link', { name: new RegExp(name) }).count())) fail(`${name} saknas`);
  }
  log('Förarchatt är skrivskyddad för förare, namnen är kvar: OK');
  await open(erik, 'Fordonsfrågor');

  // ── Admin pingar @Förare i Förarchatt ──
  await open(admin, 'Förarchatt');
  const box = admin.locator('textarea#meddelande');
  await box.waitFor({ timeout: 60000 });
  await box.click();
  await box.pressSequentially('@för');
  await admin.getByRole('option', { name: /Förare/ }).waitFor();
  await admin.screenshot({ path: S + '01-rollforslag.png' });
  await admin.keyboard.press('Enter');
  await box.pressSequentially(`samling 21:00 ${t}`);
  await admin.keyboard.press('Enter');
  await row(admin, `samling 21:00 ${t}`).waitFor({ timeout: 30000 });

  // Erik står i en annan kanal: Förarchatt får en ping-markering i listan.
  const badge = erik.getByRole('link', { name: /Förarchatt/ }).first().locator('[aria-label*="du har nämnts"]');
  await badge.waitFor({ timeout: 30000 });
  await erik.screenshot({ path: S + '02-markering.png' });
  await open(erik, 'Förarchatt');
  await row(erik, `samling 21:00 ${t}`).waitFor({ timeout: 30000 });
  if (!(await pinged(erik, `samling 21:00 ${t}`))) fail('@Förare markeras inte hos föraren');
  log('Admin pingar @Förare, föraren får markering: OK');

  // ── Admin pingar @alla i Fordonsfrågor ──
  await open(admin, 'Fordonsfrågor');
  await box.waitFor();
  await box.click();
  await box.pressSequentially('@all');
  await admin.getByRole('option', { name: /alla/ }).waitFor();
  await admin.keyboard.press('Enter');
  await box.pressSequentially(`viktigt ${t}`);
  await admin.keyboard.press('Enter');
  await open(johan, 'Fordonsfrågor');
  await row(johan, `viktigt ${t}`).waitFor({ timeout: 30000 });
  if (!(await pinged(johan, `viktigt ${t}`))) fail('@alla markeras inte hos Johan');
  await johan.screenshot({ path: S + '03-alla.png' });
  log('Admin pingar @alla: OK');

  // ── Johan (BAS) kan inte pinga grupper ──
  const jbox = johan.locator('textarea#meddelande');
  await jbox.click();
  await jbox.pressSequentially('@al');
  await johan.waitForTimeout(500);
  if (await johan.getByRole('option', { name: /alla/ }).count()) fail('BAS får förslaget @alla');
  await jbox.fill(`@alla @Förare fejk ${t}`);
  await johan.keyboard.press('Enter');
  await open(erik, 'Fordonsfrågor');
  await row(erik, `fejk ${t}`).waitFor({ timeout: 30000 });
  if (await pinged(erik, `fejk ${t}`)) fail('En vanlig medlem kunde pinga @alla');
  log('Vanlig medlem som skriver @alla pingar ingen: OK');

  for (const p of [admin, erik, johan]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await browser.close();
  log('KLART');
})().catch(async (e) => {
  console.error(e);
  for (const [n, p] of Object.entries(pages)) {
    await p.screenshot({ path: S + `fel-${n}.png` }).catch(() => {});
    require('node:fs').writeFileSync(S + `fel-${n}.txt`, [...p.errors, ...p.logs].join('\n'));
  }
  process.exit(1);
});

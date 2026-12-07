// Fästa meddelanden, @omnämnanden och lokal sökning.
// Admin äger en grupp (bara administratörer skapar grupper) och kan fästa; Sara är medlem och kan inte. I en vanlig kanal kan ingen av dem fästa.
// Sara nämner Erik med @-förslaget; omnämnandet markeras hos Erik och syns inte i klartext på servern.
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, SYNAPSE_DB_URL, shot } = require('./common.cjs');
const S = shot('fasta-');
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
  const sdb = postgres(SYNAPSE_DB_URL, { max: 1, onnotice: () => {} });
  const [erik, sara, admin] = await Promise.all([login(browser, 'erik'), login(browser, 'sara'), login(browser, 'admin', true)]);

  // ── @-förslag i Fordonsfrågor ──
  const box = sara.locator('textarea#meddelande');
  await box.click();
  await box.pressSequentially('Har du tid i kväll @natt');
  const list = sara.getByRole('listbox', { name: 'Nämn någon' });
  await list.getByRole('option', { name: 'Nattugglan' }).waitFor();
  await sara.screenshot({ path: S + '01-forslag.png' });
  await sara.keyboard.press('Enter');
  if ((await box.inputValue()) !== 'Har du tid i kväll @Nattugglan ') fail(`Fel text efter val: "${await box.inputValue()}"`);
  await box.pressSequentially(`? ${t}`);
  await sara.keyboard.press('Enter');
  const mention = row(erik, `${t}`);
  await mention.waitFor({ timeout: 30000 });
  if (!/bg-natrium\/8/.test((await mention.getAttribute('class')) ?? '')) fail('Omnämnandet markeras inte hos Erik');
  await mention.locator('span', { hasText: '@Nattugglan' }).first().waitFor();
  await erik.screenshot({ path: S + '02-omnamnd.png' });
  log('@-förslag: Sara väljer Nattugglan, Erik ser omnämnandet markerat: OK');

  // Escape stänger förslagen, och vanlig e-post ger inga förslag.
  await box.fill('');
  await box.pressSequentially('mejla mig på sara@exempel.se');
  if (await list.count()) fail('Förslag visades för en e-postadress');
  await box.pressSequentially(' @nat');
  await list.waitFor();
  await sara.keyboard.press('Escape');
  if (await list.count()) fail('Escape stängde inte förslagen');
  await box.fill('');

  // I en kanal man inte modererar finns ingen Fäst-knapp.
  await row(erik, `${t}`).hover();
  if (await erik.getByRole('button', { name: 'Fäst', exact: true }).count()) fail('Erik kan fästa i en kanal han inte modererar');
  log('Ingen Fäst-knapp i kanal utan moderatorrätt: OK');

  // ── Grupp: Admin fäster ──
  await admin.getByRole('button', { name: 'Nytt meddelande' }).click();
  await admin.getByRole('tab', { name: 'Ny grupp' }).click();
  await admin.getByLabel('Gruppens namn').fill('Tisdagsträffen');
  await admin.getByPlaceholder('Sök på namn eller användarnamn').fill('Gat');
  await admin.getByRole('button', { name: /Gatlyktan/ }).click();
  await admin.getByRole('button', { name: 'Skapa grupp' }).click();
  await admin.waitForSelector('h1:has-text("Tisdagsträffen")');
  const rule = `Samling vid hamnen 21:00 ${t}`;
  await send(admin, rule);
  for (let i = 0; i < 3; i++) await send(admin, `Fyllnad ${i} ${t}`);
  await row(admin, rule).hover();
  await admin.getByRole('button', { name: 'Fäst', exact: true }).click();
  const bar = (p) => p.getByTestId('fasta-meddelanden');
  await bar(admin).getByText(rule).waitFor({ timeout: 20000 });

  await sara.getByRole('link', { name: /Tisdagsträffen/ }).click({ timeout: 30000 });
  await bar(sara).getByText(rule).waitFor({ timeout: 30000 });
  await sara.screenshot({ path: S + '03-fast-hos-sara.png' });
  await row(sara, rule).hover();
  if (await sara.getByRole('button', { name: 'Fäst', exact: true }).count() || await sara.getByRole('button', { name: 'Lossa', exact: true }).count()) fail('Sara kan fästa i en grupp hon inte äger');
  log('Admin fäster i sin grupp, Sara ser det men kan inte fästa: OK');

  // Klick i fältet hoppar till meddelandet.
  await bar(sara).getByRole('button', { name: /Samling vid hamnen/ }).click();
  await row(sara, rule).waitFor();
  log('Klick på det fästa meddelandet visar det: OK');

  // ── Lokal sökning ──
  await sara.getByRole('button', { name: 'Sök', exact: true }).click();
  await sara.getByLabel('Sök i meddelanden').fill('fyllnad 1');
  await sara.getByTestId('sokresultat-antal').getByText('1 träff').waitFor();
  await sara.getByLabel('Sök i meddelanden').fill('HAMNEN');
  await sara.getByTestId('sokresultat').getByRole('button', { name: /Samling vid/ }).click();
  await sara.screenshot({ path: S + '04-sok.png' });
  await sara.getByLabel('Sök i meddelanden').fill('finns inte alls');
  await sara.getByText('Inga träffar.').waitFor();
  await sara.keyboard.press('Escape');
  if (await sara.getByRole('search').count()) fail('Escape stängde inte sökningen');
  log('Lokal sökning hittar dekrypterade meddelanden: OK');

  // Servern vet bara vilket id som är fäst, inte vad det står.
  const [leak] = await sdb`SELECT 1 FROM event_json WHERE json LIKE ${'%hamnen%'} OR json LIKE ${'%Nattugglan%'} LIMIT 1`;
  if (leak) fail('Klartext från fästa meddelanden eller omnämnanden finns på servern');
  const [pin] = await sdb`SELECT count(*)::int AS n FROM current_state_events WHERE type = 'm.room.pinned_events'`;
  if (!pin.n) fail('Ingen m.room.pinned_events på servern');
  log('Servern har bara id:t för det fästa meddelandet, ingen klartext: OK');

  // ── Admin lossar ──
  await bar(admin).getByRole('button', { name: '1 fäst' }).click();
  await admin.getByRole('dialog', { name: 'Fästa meddelanden' }).getByRole('button', { name: 'Lossa', exact: true }).click();
  await bar(sara).waitFor({ state: 'detached', timeout: 30000 });
  log('Admin lossar, fältet försvinner hos Sara: OK');

  for (const p of [erik, sara, admin]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await sdb.end();
  await browser.close();
  log('KLART');
})().catch((e) => { console.error(e); process.exit(1); });

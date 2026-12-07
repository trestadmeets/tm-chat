// Fästa meddelanden, @omnämnanden och lokal sökning.
// Erik äger en grupp och kan fästa; Sara är medlem och kan inte. I en vanlig kanal kan ingen av dem fästa.
// Sara nämner Erik med @-förslaget; omnämnandet markeras hos Erik och syns inte i klartext på servern.
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, SYNAPSE_DB_URL, shot } = require('./common.cjs');
const S = shot('fasta-');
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
  const [erik, sara] = await Promise.all([login(browser, 'erik'), login(browser, 'sara')]);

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

  // ── Grupp: Erik fäster ──
  await erik.getByRole('button', { name: 'Nytt meddelande' }).click();
  await erik.getByRole('tab', { name: 'Ny grupp' }).click();
  await erik.getByLabel('Gruppens namn').fill('Tisdagsträffen');
  await erik.getByPlaceholder('Sök på namn eller användarnamn').fill('Gat');
  await erik.getByRole('button', { name: /Gatlyktan/ }).click();
  await erik.getByRole('button', { name: 'Skapa grupp' }).click();
  await erik.waitForSelector('h1:has-text("Tisdagsträffen")');
  const rule = `Samling vid hamnen 21:00 ${t}`;
  await send(erik, rule);
  for (let i = 0; i < 3; i++) await send(erik, `Fyllnad ${i} ${t}`);
  await row(erik, rule).hover();
  await erik.getByRole('button', { name: 'Fäst', exact: true }).click();
  const bar = (p) => p.getByTestId('fasta-meddelanden');
  await bar(erik).getByText(rule).waitFor({ timeout: 20000 });

  await sara.getByRole('link', { name: /Tisdagsträffen/ }).click({ timeout: 30000 });
  await bar(sara).getByText(rule).waitFor({ timeout: 30000 });
  await sara.screenshot({ path: S + '03-fast-hos-sara.png' });
  await row(sara, rule).hover();
  if (await sara.getByRole('button', { name: 'Fäst', exact: true }).count() || await sara.getByRole('button', { name: 'Lossa', exact: true }).count()) fail('Sara kan fästa i en grupp hon inte äger');
  log('Erik fäster i sin grupp, Sara ser det men kan inte fästa: OK');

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

  // ── Erik lossar ──
  await bar(erik).getByRole('button', { name: '1 fäst' }).click();
  await erik.getByRole('dialog', { name: 'Fästa meddelanden' }).getByRole('button', { name: 'Lossa', exact: true }).click();
  await bar(sara).waitFor({ state: 'detached', timeout: 30000 });
  log('Erik lossar, fältet försvinner hos Sara: OK');

  for (const p of [erik, sara]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await sdb.end();
  await browser.close();
  log('KLART');
})().catch((e) => { console.error(e); process.exit(1); });

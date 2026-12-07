// Krypterad chatt i kanaler: nycklar, meddelanden, svar, reaktioner, redigering,
// borttagning, att servern bara ser chiffertext, ny enhet och utloggning.
const { chromium } = require('playwright');
const postgres = require('postgres');
const S = require('./common.cjs').shot('chat-');
const { BASE, SYNAPSE_DB_URL, env } = require('./common.cjs');
const log = (...a) => console.log(...a);

async function login(browser, username, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport ?? { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => m.type() === 'error' && page.errors.push(m.text()));
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL(`${BASE}/`);
  return { ctx, page };
}

async function openChannel(page, name) {
  await page.getByRole('link', { name: new RegExp(name) }).first().click();
  await page.waitForSelector(`h1:has-text("${name}")`);
}

(async () => {
  const browser = await chromium.launch();
  const sdb = postgres(SYNAPSE_DB_URL, { max: 1, onnotice: () => {} });
  const started = Date.now();
  const secret = `Hemlig plan ${started}`;

  // ── Erik: första inloggningen, skapar återställningsnyckel ──
  const erik = await login(browser, 'erik');
  await openChannel(erik.page, 'Bilbyggen');
  await erik.page.waitForSelector('text=Skapa din återställningsnyckel', { timeout: 60000 });
  await erik.page.screenshot({ path: S + '01-skapa-nyckel.png' });
  await erik.page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click();
  const keyEl = erik.page.getByTestId('aterstallningsnyckel');
  await keyEl.waitFor({ timeout: 60000 });
  const recoveryKey = (await keyEl.innerText()).trim();
  log('återställningsnyckel skapad:', recoveryKey.length, 'tecken');
  await erik.page.screenshot({ path: S + '02-nyckel.png' });
  await erik.page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await erik.page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await erik.page.waitForSelector('textarea#meddelande', { timeout: 60000 });

  // ── Sara ──
  const sara = await login(browser, 'sara');
  await openChannel(sara.page, 'Bilbyggen');
  await sara.page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await sara.page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await sara.page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await sara.page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await sara.page.waitForSelector('textarea#meddelande', { timeout: 60000 });

  // ── Erik skriver, Sara läser ──
  await erik.page.locator('textarea#meddelande').fill(secret);
  await erik.page.keyboard.press('Enter');
  await erik.page.waitForSelector(`text=${secret}`);
  await sara.page.waitForSelector(`text=${secret}`, { timeout: 30000 });
  log('Sara läser Eriks krypterade meddelande: OK');

  // Svar, reaktion, redigering, "skriver …"
  await sara.page.locator('p.whitespace-pre-wrap', { hasText: secret }).first().hover();
  await sara.page.getByRole('button', { name: 'Svara' }).click();
  await sara.page.locator('textarea#meddelande').pressSequentially('Låter bra');
  await erik.page.waitForTimeout(4000);
  log('typing-rad hos Erik:', JSON.stringify(await erik.page.locator('p[aria-live]').allInnerTexts()));
  log('sara-composer:', await sara.page.locator('textarea#meddelande').inputValue());
  await erik.page.waitForSelector('text=Gatlyktan skriver …', { timeout: 15000 });
  log('"skriver …" visas: OK');
  await sara.page.keyboard.press('Enter');
  await erik.page.waitForSelector('text=Låter bra', { timeout: 30000 });
  await erik.page.locator('p.whitespace-pre-wrap', { hasText: 'Låter bra' }).first().hover();
  await erik.page.getByRole('button', { name: 'Reagera' }).click();
  await erik.page.getByRole('button', { name: 'Reagera med 👍' }).click();
  await sara.page.waitForSelector('button[aria-pressed]:has-text("👍")', { timeout: 30000 });
  log('Reaktion syns hos Sara: OK');
  await erik.page.locator('p.whitespace-pre-wrap', { hasText: secret }).first().hover();
  await erik.page.getByRole('button', { name: 'Redigera' }).click();
  await erik.page.locator('textarea#meddelande').fill(`${secret} (ändrad)`);
  await erik.page.keyboard.press('Enter');
  await sara.page.waitForSelector(`text=${secret} (ändrad)`, { timeout: 30000 });
  await sara.page.waitForSelector('text=(redigerat)');
  log('Redigering syns hos Sara: OK');
  await erik.page.screenshot({ path: S + '03-erik-chatt.png' });
  await sara.page.screenshot({ path: S + '04-sara-chatt.png' });

  // ── Servern ser bara chiffertext ──
  await new Promise((r) => setTimeout(r, 1500));
  const plain = await sdb`SELECT count(*)::int AS n FROM event_json WHERE json LIKE ${'%' + secret.split(' ')[2] + '%'}`;
  const enc = await sdb`SELECT count(*)::int AS n FROM events WHERE type = 'm.room.encrypted'`;
  // Bara händelser från den här körningen (API-testerna delar Synapse med utvecklingsmiljön).
  const plainMsgs = await sdb`SELECT count(*)::int AS n FROM events e JOIN rooms r USING (room_id) WHERE e.type = 'm.room.message' AND e.origin_server_ts >= ${started}`;
  log(`Synapse-databasen: klartext med hemligheten=${plain[0].n}, krypterade händelser=${enc[0].n}, okrypterade meddelanden=${plainMsgs[0].n}`);
  if (plain[0].n !== 0 || plainMsgs[0].n !== 0) throw new Error('KLARTEXT HITTAD PÅ SERVERN');

  // ── Ta bort meddelande ──
  await sara.page.locator('p.whitespace-pre-wrap', { hasText: 'Låter bra' }).first().hover();
  await sara.page.getByRole('button', { name: 'Ta bort' }).click();
  await sara.page.getByRole('dialog').getByRole('button', { name: 'Ta bort' }).click();
  await erik.page.waitForSelector('text=Meddelandet togs bort', { timeout: 30000 });
  log('Borttaget meddelande försvinner hos Erik: OK');

  // ── Eriks nya enhet: verifiera med återställningsnyckeln, läs historiken ──
  const erik2 = await login(browser, 'erik', { viewport: { width: 390, height: 800 } });
  await erik2.page.goto(`${BASE}${new URL(erik.page.url()).pathname}`);
  await erik2.page.waitForSelector('text=Verifiera den här enheten', { timeout: 60000 });
  await erik2.page.screenshot({ path: S + '05-ny-enhet.png' });
  await erik2.page.getByRole('button', { name: 'Använd återställningsnyckeln' }).click();
  await erik2.page.getByLabel('Återställningsnyckel').fill('fel nyckel');
  await erik2.page.getByRole('button', { name: 'Verifiera', exact: true }).click();
  await erik2.page.waitForSelector('text=Det ser inte ut som en återställningsnyckel');
  await erik2.page.getByLabel('Återställningsnyckel').fill(recoveryKey);
  await erik2.page.getByRole('button', { name: 'Verifiera', exact: true }).click();
  await erik2.page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  try { await erik2.page.waitForSelector(`text=${secret} (ändrad)`, { timeout: 60000 }); } catch (e) { await erik2.page.screenshot({ path: S + 'fel-ny-enhet.png' }); log('erik2:', (await erik2.page.locator('main').innerText()).slice(0, 600)); throw e; }
  log('Ny enhet verifierad med återställningsnyckeln och läser historiken från säkerhetskopian: OK');
  await erik2.page.screenshot({ path: S + '06-ny-enhet-las.png' });

  // ── Johan (BAS) ser inte Förarlista ──
  const johan = await login(browser, 'johan');
  await johan.page.waitForSelector('text=Fordonsfrågor');
  if (await johan.page.getByRole('link', { name: /Förarlista/ }).count()) throw new Error('BAS ser Förarlista');
  log('BAS ser inte Förarlista: OK');

  // ── Meddelande som kom medan man var borta, från någon man aldrig sett ──
  // Johan stänger fliken. Kalle loggar in för första gången och skriver. När Johan kommer tillbaka
  // (samma enhet) var Kalles identitet okänd när meddelandet dekrypterades; det ska ändå bli läsbart.
  await openChannel(johan.page, 'Bilbyggen');
  await johan.page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await johan.page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await johan.page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await johan.page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await johan.page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  const bilbyggen = new URL(johan.page.url()).pathname;
  await johan.page.close();
  const kalle = await login(browser, 'kalle');
  await openChannel(kalle.page, 'Bilbyggen');
  await kalle.page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await kalle.page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await kalle.page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await kalle.page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await kalle.page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  const away = `Medan du var borta ${started}`;
  await kalle.page.locator('textarea#meddelande').fill(away);
  await kalle.page.keyboard.press('Enter');
  await kalle.page.locator('[data-event-id^="$"]', { hasText: away }).waitFor({ timeout: 30000 });
  johan.page = await johan.ctx.newPage();
  johan.page.errors = [];
  await johan.page.goto(`${BASE}${bilbyggen}`);
  await johan.page.waitForSelector(`text=${away}`, { timeout: 30000 });
  log('Meddelande som kom medan man var borta går att läsa när man kommer tillbaka: OK');

  // ── Utloggning tar bort chattenheten ──
  await erik2.page.getByRole('button', { name: 'Öppna menyn' }).click();
  await erik2.page.getByRole('button', { name: 'Logga ut' }).click();
  await erik2.page.waitForURL(`${BASE}/logga-in`);
  const keys = await erik2.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tm.chatt')));
  log('Lokala chattuppgifter efter utloggning:', keys.length);

  for (const [n, p] of [['erik', erik.page], ['sara', sara.page], ['erik2', erik2.page], ['johan', johan.page], ['kalle', kalle.page]]) {
    const errs = p.errors.filter((e) => !/401|Failed to load resource|Unable to refresh token/.test(e));
    if (errs.length) log(`Konsolfel (${n}):`, errs.slice(0, 5));
  }
  await sdb.end();
  await browser.close();
  log('KLART');
})().catch((e) => { console.error('FEL:', e); process.exit(1); });

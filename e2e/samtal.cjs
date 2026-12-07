// Samtal (DM och grupp), verifiering mellan enheter och larmet för tjänstekontot.
const { chromium } = require('playwright');
const crypto = require('node:crypto');
const postgres = require('postgres');
const S = require('./common.cjs').shot('samtal-');
const { BASE, SYNAPSE_DB_URL, env } = require('./common.cjs');
const log = (...a) => console.log(...a);

async function login(browser, username, viewport) {
  const ctx = await browser.newContext({ viewport: viewport ?? { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.logs = [];
  page.on('console', (m) => page.logs.push(`${m.type()}: ${m.text().slice(0, 300)}`));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL(`${BASE}/`);
  return { ctx, page };
}
/** Första gången: skapa återställningsnyckel via en kanal. */
async function setupKeys(page) {
  await page.getByRole('link', { name: /Fordonsfrågor/ }).click();
  await page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  const key = (await page.getByTestId('aterstallningsnyckel').innerText({ timeout: 60000 })).trim();
  await page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  return key;
}
async function send(page, text) {
  await page.locator('textarea#meddelande').fill(text);
  await page.keyboard.press('Enter');
  await page.waitForSelector(`p.whitespace-pre-wrap:has-text("${text}")`, { timeout: 30000 });
}

(async () => {
  const browser = await chromium.launch();
  const t = Date.now();

  const erik = await login(browser, 'erik');
  const sara = await login(browser, 'sara');
  const johan = await login(browser, 'johan');
  await Promise.all([setupKeys(erik.page), setupKeys(sara.page), setupKeys(johan.page)]);

  // ── DM: Johan (BAS) skriver till Sara ──
  await johan.page.getByRole('button', { name: 'Nytt meddelande' }).click();
  await johan.page.getByPlaceholder('Sök på namn eller användarnamn').fill('Sara');
  await johan.page.getByRole('button', { name: /Gatlyktan/ }).click();
  await johan.page.waitForURL(/\/samtal\//);
  await johan.page.waitForSelector('h1:has-text("Gatlyktan")');
  await send(johan.page, `Hej Sara ${t}`);
  await sara.page.getByRole('link', { name: /Avgasröret/ }).click({ timeout: 30000 });
  await sara.page.waitForSelector(`text=Hej Sara ${t}`, { timeout: 30000 });
  log('DM: Sara läser Johans meddelande: OK');
  await sara.page.screenshot({ path: S + '01-dm.png' });

  // ── Grupp: Erik skapar med Sara och Johan ──
  await erik.page.getByRole('button', { name: 'Nytt meddelande' }).click();
  await erik.page.getByRole('tab', { name: 'Ny grupp' }).click();
  await erik.page.getByLabel('Gruppens namn').fill('Bilresa');
  await erik.page.getByPlaceholder('Sök på namn eller användarnamn').fill('a');
  await erik.page.getByRole('button', { name: /Gatlyktan/ }).click();
  await erik.page.getByRole('button', { name: /Avgasröret/ }).click();
  await erik.page.getByRole('button', { name: 'Skapa grupp' }).click();
  await erik.page.waitForSelector('h1:has-text("Bilresa")');
  await send(erik.page, `Avfärd klockan 8 ${t}`);
  await johan.page.getByRole('link', { name: /Bilresa/ }).click({ timeout: 30000 });
  await johan.page.waitForSelector(`text=Avfärd klockan 8 ${t}`, { timeout: 30000 });
  log('Grupp: Johan läser Eriks meddelande: OK');

  // Johan (inte ägare) ser inga ändringsknappar
  await johan.page.getByRole('button', { name: 'Gruppen' }).click();
  await johan.page.waitForSelector('text=Bara gruppens ägare kan ändra namn och medlemmar.');
  if (await johan.page.getByRole('button', { name: /Ta bort Sara/ }).count()) throw new Error('Medlem ser ta bort-knapp');
  await johan.page.keyboard.press('Escape');

  // Erik tar bort Johan → Johan kan inte läsa nya meddelanden
  await erik.page.getByRole('button', { name: 'Gruppen' }).click();
  await erik.page.screenshot({ path: S + '02-grupp-installningar.png' });
  await erik.page.getByRole('button', { name: 'Ta bort Avgasröret' }).click();
  await erik.page.waitForSelector('button[aria-label="Ta bort Avgasröret"]', { state: 'detached', timeout: 30000 });
  await erik.page.keyboard.press('Escape');
  await johan.page.waitForSelector('text=Samtalet finns inte, eller så är du inte med i det längre.', { timeout: 30000 });
  log('Borttagen medlem: gruppen försvinner för Johan direkt: OK');
  await send(erik.page, `Efter att Johan togs bort ${t}`);
  await sara.page.getByRole('link', { name: /Bilresa/ }).click({ timeout: 30000 });
  await sara.page.waitForSelector(`text=Efter att Johan togs bort ${t}`, { timeout: 30000 });

  // Servern: Johan är inte medlem, och klartexten finns inte i Synapse
  const sdb = postgres(SYNAPSE_DB_URL, { max: 1, onnotice: () => {} });
  const plain = await sdb`SELECT count(*)::int AS n FROM event_json WHERE json LIKE ${`%Johan togs bort ${t}%`} OR json LIKE ${`%Hej Sara ${t}%`}`;
  log('Klartext från DM och grupp i Synapse:', plain[0].n);
  if (plain[0].n !== 0) throw new Error('KLARTEXT PÅ SERVERN');
  await erik.page.screenshot({ path: S + '03-grupp.png' });

  // ── Ny enhet för Sara, verifierad med emoji från hennes första enhet ──
  const sara2 = await login(browser, 'sara', { width: 390, height: 800 });
  await sara2.page.getByRole('link', { name: /Fordonsfrågor/ }).click();
  await sara2.page.getByRole('button', { name: 'Verifiera med en annan inloggad enhet' }).click({ timeout: 60000 });
  await sara.page.getByRole('button', { name: 'Det var jag – fortsätt' }).click({ timeout: 30000 });
  await sara2.page.getByRole('button', { name: 'Jämför symboler i stället' }).click({ timeout: 30000 });
  await sara2.page.waitForSelector('ol[aria-label="Symboler att jämföra"] li', { timeout: 30000 });
  await sara.page.waitForSelector('ol[aria-label="Symboler att jämföra"] li', { timeout: 30000 });
  const e1 = await sara.page.locator('ol[aria-label="Symboler att jämföra"]').innerText();
  const e2 = await sara2.page.locator('ol[aria-label="Symboler att jämföra"]').innerText();
  if (e1 !== e2) throw new Error('Olika emoji på enheterna');
  log('Samma emoji på båda enheterna:', e1.replace(/\s+/g, ' ').slice(0, 80));
  await sara2.page.screenshot({ path: S + '04-emoji-ny-enhet.png' });
  await sara.page.screenshot({ path: S + '05-emoji-gammal-enhet.png' });
  await sara.page.getByRole('button', { name: 'De stämmer', exact: true }).click();
  await sara2.page.getByRole('button', { name: 'De stämmer', exact: true }).click();
  await sara2.page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  await sara.page.waitForSelector('text=Enheten är verifierad.', { timeout: 30000 });
  log('Ny enhet verifierad med emoji-jämförelse: OK');
  await sara2.page.goto(`${BASE}${new URL(sara.page.url()).pathname}`);
  try { await sara2.page.waitForSelector(`text=Efter att Johan togs bort ${t}`, { timeout: 90000 }); } catch (e) {
    await sara2.page.screenshot({ path: S + 'fel-historik.png' });
    log('sara2:', (await sara2.page.locator('main').innerText()).slice(0, 800));
    require('node:fs').writeFileSync(S + 'fel-sara2-konsol.txt', sara2.page.logs.join('\n'));
    throw e;
  }
  log('Den verifierade enheten läser gruppens historik: OK');

  // ── Ny identitet: Johan börjar om på en ny enhet. Sara måste bekräfta innan hon skriver. ──
  const johan2 = await login(browser, 'johan');
  await johan2.page.getByRole('link', { name: /Fordonsfrågor/ }).click();
  await johan2.page.getByRole('button', { name: 'Jag har inte tillgång till någon av dem' }).click({ timeout: 60000 });
  await johan2.page.getByText('Jag förstår att äldre meddelanden inte går att få tillbaka.').click();
  await johan2.page.getByLabel('Ditt lösenord för Trestad Meets').fill('utveckling-1234');
  await johan2.page.getByRole('button', { name: 'Börja om' }).click();
  await johan2.page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await johan2.page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await johan2.page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
  await johan2.page.waitForSelector('textarea#meddelande', { timeout: 60000 });
  await sara.page.getByRole('button', { name: 'Stäng' }).first().click();
  await sara.page.getByRole('link', { name: /Avgasröret/ }).click();
  await sara.page.waitForSelector('text=har en ny krypteringsidentitet', { timeout: 60000 });
  if (await sara.page.locator('textarea#meddelande').count()) throw new Error('Skrivfältet visas trots ny identitet');
  await sara.page.screenshot({ path: S + '07-ny-identitet.png' });
  await sara.page.getByRole('button', { name: 'Jag förstår' }).click();
  await sara.page.waitForSelector('textarea#meddelande', { timeout: 30000 });
  await send(sara.page, `Efter bytet ${t}`);
  await johan2.page.getByRole('link', { name: /Gatlyktan/ }).click();
  await johan2.page.waitForSelector(`text=Efter bytet ${t}`, { timeout: 30000 });
  log('Ny identitet: varning, inget skrivfält förrän man bekräftat, sedan fungerar det: OK');

  // ── Larmet: tjänstekontot får en enhet ──
  const bot = `@${env.MATRIX_BOT_LOCALPART || 'trestad'}:${env.MATRIX_SERVER_NAME}`;
  const as = (path, body, method = 'POST') => fetch(`${env.MATRIX_INTERNAL_URL}/_matrix/client/v3${path}${path.includes('?') ? '&' : '?'}user_id=${encodeURIComponent(bot)}`, {
    method, headers: { authorization: `Bearer ${env.MATRIX_AS_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());
  // En angripare med tillgång till serverns databas lägger in en enhet åt tjänstekontot.
  const deviceId = 'ANGRIPARE' + Date.now();
  await sdb`INSERT INTO devices (user_id, device_id, display_name) VALUES (${bot}, ${deviceId}, 'Smygenhet')`;
  const kp = crypto.generateKeyPairSync('ed25519');
  const ed = kp.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64').replace(/=+$/, '');
  const curve = crypto.generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64').replace(/=+$/, '');
  const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v);
  const dk = { user_id: bot, device_id: deviceId, algorithms: ['m.olm.v1.curve25519-aes-sha2', 'm.megolm.v1.aes-sha2'], keys: { [`curve25519:${deviceId}`]: curve, [`ed25519:${deviceId}`]: ed } };
  dk.signatures = { [bot]: { [`ed25519:${deviceId}`]: crypto.sign(null, Buffer.from(canonical(dk)), kp.privateKey).toString('base64').replace(/=+$/, '') } };
  await fetch(`${env.MATRIX_INTERNAL_URL}/_matrix/client/v3/keys/upload?user_id=${encodeURIComponent(bot)}&device_id=${deviceId}`, { method: 'POST', headers: { authorization: `Bearer ${env.MATRIX_AS_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ device_keys: dk }) });
  await erik.page.reload();
  await erik.page.waitForSelector('text=Chatten är stoppad av säkerhetsskäl', { timeout: 60000 });
  if (await erik.page.locator('textarea#meddelande').count()) throw new Error('Skrivfältet finns kvar trots larm');
  log('Larm när tjänstekontot får en enhet, och inget skrivfält: OK');
  await erik.page.screenshot({ path: S + '06-larm.png' });
  // Städa: ta bort enheten igen
  await as('/delete_devices', { devices: [deviceId] });

  for (const [n, p] of [['erik', erik.page], ['sara', sara.page], ['sara2', sara2.page], ['johan', johan.page], ['johan2', johan2.page]]) {
    if (p.errors.length) log(`Sidfel (${n}):`, p.errors.slice(0, 3));
  }
  await sdb.end();
  await browser.close();
  log('KLART');
})().catch((e) => { console.error('FEL:', e); process.exit(1); });

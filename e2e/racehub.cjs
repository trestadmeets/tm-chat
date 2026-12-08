// Race hub, KVÄLLSLISTA som går ut och wipe.
// Admin ger Johan KVÄLLSLISTA, lägger in en plats och släpper den. Erik (förare) ser den direkt,
// Johan (publik) först när den släpps till publiken. Sedan wipeas Kvällslista i tre steg.
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const postgres = require('postgres');
const { BASE, env, shot } = require('./common.cjs');
const S = shot('racehub-');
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
    page.totpSecret = secret;
    await page.getByLabel('Kod från appen').fill(totp(secret));
    await page.getByRole('button', { name: 'Aktivera', exact: true }).click();
    await page.getByText('Aktiverad.').first().waitFor();
  }
  return page;
}


let pages = {};
/** Väntar tills en ny TOTP-kod gäller, eftersom samma kod inte får användas två gånger. */
async function freshCode(page, secret) {
  const first = totp(secret);
  while (totp(secret) === first) await page.waitForTimeout(1000);
  return totp(secret);
}

(async () => {
  const t = Date.now();
  const name = `GKN ${String(t).slice(-4)}`;
  const address = `Flygfältsvägen ${t % 100}, Trollhättan`;
  const mapsUrl = `https://maps.app.goo.gl/e2e${t}`;
  const browser = await chromium.launch();
  const db = postgres(env.DATABASE_ADMIN_URL.replace(/\/[^/]*$/, '/trestad_dev'), { max: 1, onnotice: () => {} });
  const [admin, erik, johan] = await Promise.all([login(browser, 'admin', true), login(browser, 'erik'), login(browser, 'johan')]);
  const channels = (p) => p.getByRole('navigation', { name: 'Kanaler' });

  // ── Johan har bara BAS: ingen infokanal ──
  await johan.goto(`${BASE}/`);
  await channels(johan).getByText('Fordonsfrågor').waitFor();
  if (await channels(johan).getByRole('link', { name: /Kvällslista/ }).count()) fail('BAS ser Kvällslista');

  // ── Admin ger Johan KVÄLLSLISTA efter betalning. Den går ut efter 24 timmar. ──
  const [{ id: johanId }] = await db`SELECT id FROM users WHERE username = 'johan'`;
  await admin.goto(`${BASE}/admin/anvandare/${johanId}`);
  await admin.getByRole('switch', { name: 'KVÄLLSLISTA av' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Lägg till' }).click();
  await admin.getByText(/^Tas bort automatiskt \d/).waitFor();
  const [{ hours }] = await db`SELECT extract(epoch FROM expires_at - granted_at) / 3600 AS hours FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                               WHERE ur.user_id = ${johanId} AND r.key = 'kvallslista' AND ur.revoked_at IS NULL`;
  if (Number(hours) !== 24) fail(`KVÄLLSLISTA gäller ${hours} timmar`);
  await channels(johan).getByRole('link', { name: /Kvällslista/ }).waitFor({ timeout: 20000 });
  log('Admin ger KVÄLLSLISTA, den gäller i 24 timmar och Johan får infokanalen direkt: OK');

  // ── Race hub: lägg in en plats ──
  await admin.goto(`${BASE}/admin/racehub`);
  await admin.getByRole('button', { name: 'Ny plats' }).click();
  await admin.getByLabel('Namn').fill(name);
  await admin.getByLabel('Google Maps-länk').fill('https://evil.example/maps');
  await admin.getByText('Det här är ingen Google Maps-länk.').waitFor();
  await admin.getByLabel('Google Maps-länk').fill(mapsUrl);
  await admin.getByLabel('Adress').fill(address);
  await admin.getByRole('button', { name: 'Lägg till plats' }).click();
  await admin.getByRole('list', { name: 'Platser' }).getByRole('button', { name: new RegExp(name) }).click();
  const menu = admin.getByRole('dialog');
  await menu.getByRole('button', { name: 'Släpp för förare och publik direkt' }).waitFor();
  await menu.getByRole('button', { name: /Förare först, publik om 15 min/ }).waitFor();
  await admin.screenshot({ path: S + '01-meny.png' });
  await menu.getByRole('button', { name: '10 min' }).click();
  await menu.waitFor({ state: 'detached' });
  await admin.getByText(/Publiken får den kl\./).waitFor();
  await admin.screenshot({ path: S + '02-hub.png' });
  log('Admin lägger in en plats (bara Google Maps-länkar godtas) och släpper den med publiken om 10 min: OK');

  // ── Förarna får den direkt ──
  await erik.goto(`${BASE}/`);
  await channels(erik).getByRole('link', { name: /Förarlista/ }).click();
  const driverPanel = erik.getByRole('region', { name: 'Var racet är' });
  await driverPanel.getByText(address).waitFor({ timeout: 15000 });
  const href = await driverPanel.getByRole('link', { name: 'Öppna i Google Maps' }).first().getAttribute('href');
  if (href !== mapsUrl) fail(`Fel kartlänk: ${href}`);
  await erik.screenshot({ path: S + '03-forare.png' });

  // ── Publiken får den inte än ──
  await channels(johan).getByRole('link', { name: /Kvällslista/ }).click();
  const publicPanel = johan.getByRole('region', { name: 'Var racet är' });
  await publicPanel.getByText(/Platsutskick kommer om (9|10) min/).waitFor({ timeout: 15000 });
  if (await publicPanel.getByText(address).count()) fail('Publiken ser platsen före förarna');
  await johan.screenshot({ path: S + '03b-publik-vantar.png' });
  log('Förarna ser platsen och kartlänken direkt, publiken ser bara att den kommer om 10 min: OK');

  // ── Admin släpper till publiken i förtid, Johan ser den utan att ladda om ──
  await admin.getByRole('button', { name: 'Släpp till publiken nu' }).first().click();
  await admin.getByText('Publiken ser den').first().waitFor();
  await publicPanel.getByText(address).waitFor({ timeout: 20000 });
  if (await publicPanel.getByText(/Publiken får den/).count()) fail('Publiken ser när platsen släpps');
  await johan.screenshot({ path: S + '04-publik.png' });
  log('Admin släpper till publiken nu, Johan ser platsen live: OK');

  // ── Aktuell plats syns tydligt ──
  await driverPanel.getByTestId('aktuell-plats').getByText('AKTUELL PLATS').waitFor();
  await publicPanel.getByTestId('aktuell-plats').getByText('AKTUELL PLATS').waitFor();
  log('Platsen visas som AKTUELL PLATS för förare och publik: OK');

  // ── Enbart förare: publiken ser den aldrig ──
  const secret = `Lagret ${String(t).slice(-4)}`;
  await admin.goto(`${BASE}/admin/racehub`);
  await admin.getByRole('button', { name: 'Ny plats' }).click();
  await admin.getByLabel('Namn').fill(secret);
  await admin.getByLabel('Google Maps-länk').fill(`https://maps.app.goo.gl/lagret${t}`);
  await admin.getByLabel('Adress').fill(`Lagergatan ${t % 100}, Trestad`);
  await admin.getByRole('button', { name: 'Lägg till plats' }).click();
  await admin.getByRole('list', { name: 'Platser' }).getByRole('button', { name: new RegExp(secret) }).click();
  await admin.getByRole('dialog').getByRole('button', { name: /Släpp för enbart förare/ }).click();
  await admin.getByRole('dialog').waitFor({ state: 'detached' });
  await admin.getByText('Gäller nu. Bara förarna ser den.').waitFor();
  await driverPanel.getByText(secret).waitFor({ timeout: 20000 });
  await driverPanel.getByText('Enbart förare. Publiken får den aldrig.').waitFor();
  await johan.waitForTimeout(3000);
  if (await publicPanel.getByText(secret).count()) fail('Publiken ser en plats för enbart förare');
  if (await publicPanel.getByText(/Platsutskick kommer/).count()) fail('Publiken ser att en plats för enbart förare är på väg');
  await publicPanel.getByText(address).waitFor();
  await erik.screenshot({ path: S + '04b-enbart-forare.png' });
  log('Enbart förare: förarna ser platsen, publiken ser varken den eller att den finns: OK');

  // ── Wipe av Kvällslista: tre steg och en ny kod ──
  await admin.goto(`${BASE}/admin/kanaler`);
  await admin.getByRole('button', { name: 'Wipe Kvällslista' }).click();
  const dlg = admin.getByRole('dialog');
  await dlg.getByText('Steg 1 av 3').waitFor();
  if (await dlg.getByRole('button', { name: 'Fortsätt' }).isEnabled()) fail('Wipe kan startas utan att bekräfta');
  await dlg.getByRole('checkbox').check();
  await dlg.getByRole('button', { name: 'Fortsätt' }).click();
  await dlg.getByLabel(/Skriv kanalens namn/).fill('kvällslista');
  if (await dlg.getByRole('button', { name: 'Fortsätt' }).isEnabled()) fail('Fel namn godtas');
  await dlg.getByLabel(/Skriv kanalens namn/).fill('Kvällslista');
  await dlg.getByRole('button', { name: 'Fortsätt' }).click();
  await dlg.getByLabel('Kod från tvåstegsappen').fill('000000');
  await dlg.getByRole('button', { name: 'Wipe Kvällslista' }).click();
  await dlg.getByText('Fel kod.').waitFor();
  await dlg.getByLabel('Kod från tvåstegsappen').fill(await freshCode(admin, admin.totpSecret));
  await admin.screenshot({ path: S + '05-wipe-steg3.png' });
  await dlg.getByRole('button', { name: 'Wipe Kvällslista' }).click();
  await dlg.getByText(/Rollerna är borttagna/).waitFor();
  await channels(johan).getByText('Fordonsfrågor').waitFor();
  const gone = async (p) => { for (let i = 0; i < 30; i++) { if (!(await channels(p).getByRole('link', { name: /Kvällslista/ }).count())) return; await p.waitForTimeout(500); } fail('Kvällslista finns kvar'); };
  await gone(johan);
  await gone(erik);
  await channels(erik).getByRole('link', { name: /Förarlista/ }).waitFor(); // andra roller rörs inte
  const left = await db`SELECT count(*)::int AS n FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                        WHERE r.key = 'kvallslista' AND ur.revoked_at IS NULL AND NOT user_is_staff(ur.user_id)`;
  if (left[0].n !== 0) fail('Någon har kvar KVÄLLSLISTA');
  const [w] = await db`SELECT after FROM audit_log WHERE action = 'kanal.wipe' ORDER BY id DESC LIMIT 1`;
  if (w.after.kanal !== 'Kvällslista') fail('Wipen loggades inte');
  log('Wipe kräver tre steg och ny kod, tar bort KVÄLLSLISTA från alla och loggas: OK');

  // ── Ingen klartext ──
  const dump = JSON.stringify(await db`SELECT name_enc::text, maps_url_enc::text, address_enc::text FROM race_locations`)
    + JSON.stringify(await db`SELECT name_enc::text, maps_url_enc::text, address_enc::text FROM race_releases`)
    + JSON.stringify(await db`SELECT after::text FROM audit_log WHERE action LIKE 'race.%'`);
  for (const s of [address, mapsUrl, name]) if (dump.includes(s) || dump.includes(Buffer.from(s).toString('hex'))) fail(`Klartext i databasen: ${s}`);
  log('Platserna är krypterade i databasen och syns inte i loggen: OK');

  for (const p of [admin, erik, johan]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await db.end();
  await browser.close();
  log('KLART');
})().catch(async (e) => {
  console.error(e);
  for (const [n, p] of Object.entries(pages)) await p.screenshot({ path: S + `fel-${n}.png` }).catch(() => {});
  process.exit(1);
});

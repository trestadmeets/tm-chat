// Tävling från början till slut: admin öppnar ett event, förare anmäler sig och får en QR-kod,
// crew skannar koden och godkänner eller nekar. Prispotten uppdateras live hos alla.
// Den som har betalat kan läsa tävlingens infokanal, där bara admin skriver.
// Kör mot en nyåterställd utvecklingsmiljö (pnpm dev:reset).
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { BASE, shot } = require('./common.cjs');
const S = shot('tavling-');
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

async function login(browser, username, viewport) {
  const ctx = await browser.newContext({ viewport: viewport ?? { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/logga-in'));
  return page;
}

/** Första gången i chatten: skapa återställningsnyckel. */
async function setupKeys(page) {
  await page.getByRole('button', { name: 'Skapa återställningsnyckel' }).click({ timeout: 60000 });
  await page.getByTestId('aterstallningsnyckel').waitFor({ timeout: 60000 });
  await page.getByText('Jag har sparat nyckeln på ett säkert ställe.').click();
  await page.getByRole('button', { name: 'Fortsätt till chatten' }).click();
}

async function crewScan(admin, code) {
  await admin.getByRole('button', { name: 'Skanna betalning' }).first().click();
  await admin.getByLabel('Eller klistra in koden').fill(code);
  await admin.getByRole('button', { name: 'Sök upp' }).click();
  await admin.getByTestId('betalning').waitFor();
}

async function join(page, carMake, carModel, regPlate) {
  await page.getByLabel('Bilmärke').fill(carMake);
  await page.getByLabel('Bilmodell').fill(carModel);
  await page.getByLabel('Registreringsnummer').fill(regPlate);
  await page.getByRole('button', { name: 'Reservera plats' }).click();
  await page.getByText('Kontakta crew för betalning').waitFor();
  const qr = page.getByTestId('betal-qr');
  await qr.waitFor();
  const code = await qr.getAttribute('data-code');
  if (!/^TMB1\./.test(code)) fail(`Oväntad betalkod: ${code}`);
  return code;
}

(async () => {
  const browser = await chromium.launch();
  const name = `Kvällsstegen ${Date.now() % 10000}`;

  // ── Admin: tvåstegsverifiering och nytt event ──
  const admin = await login(browser, 'admin');
  await admin.goto(`${BASE}/installningar/sakerhet`);
  await admin.getByRole('button', { name: 'Aktivera tvåstegsverifiering' }).click();
  const secret = (await admin.getByText(/^Nyckel:/).textContent()).replace('Nyckel:', '').trim();
  await admin.getByLabel('Kod från appen').fill(totp(secret));
  await admin.getByRole('button', { name: 'Aktivera', exact: true }).click();
  await admin.getByText('Aktiverad.').first().waitFor();

  await admin.goto(`${BASE}/admin/tavlingar`);
  await admin.getByRole('button', { name: 'Nytt event' }).click();
  await admin.getByLabel('Namn på eventet').fill(name);
  await admin.getByLabel('Beskrivning').fill('Stegen körs efter mörkrets inbrott. Samling 21:00.');
  await admin.getByLabel('Buy-in (kr)').fill('300');
  await admin.getByLabel('Serviceavgift (%)').fill('10');
  await admin.getByLabel('Max antal förare').fill('3');
  await admin.getByText('2 700 kr i prispott').waitFor(); // förhandsberäkningen för 10 förare
  await admin.screenshot({ path: S + '01-nytt-event.png' });
  await admin.getByRole('button', { name: 'Öppna eventet' }).click();
  await admin.waitForURL(/\/admin\/tavlingar\/[0-9a-f-]{36}$/);
  const compAdminUrl = admin.url();
  const compUrl = compAdminUrl.replace('/admin/tavlingar/', '/tavlingar/');
  await admin.getByRole('heading', { name }).waitFor();
  log('Admin öppnade eventet med buy-in 300 kr och 10 % serviceavgift: OK');

  // ── Erik (förare, mobil): anmäler sig ──
  const mobile = { width: 390, height: 844 };
  const erik = await login(browser, 'erik', mobile);
  await erik.getByRole('link', { name: 'Tävlingar' }).click();
  await erik.getByRole('link', { name: new RegExp(name) }).click();
  await erik.getByTestId('prispott').waitFor();
  if ((await erik.getByTestId('prispott').textContent()).trim() !== '0 kr') fail('Potten borde vara 0 kr');
  // OBS om reservationen syns innan man anmäler sig.
  await erik.getByText(/Din plats reserveras i\s*5 minuter/).waitFor();
  await erik.screenshot({ path: S + '02-ga-med.png', fullPage: true });
  // Föraren anmäler sig under kontots alias – inget namn efterfrågas.
  if ((await erik.getByTestId('mitt-alias').textContent()) !== 'Nattugglan') fail('Fel alias i anmälan');
  if (await erik.getByLabel(/^Namn/).count()) fail('Anmälan frågar efter namn');
  log('Anmälan visar kontots alias, inget namn: OK');
  const erikCode = await join(erik, 'Volvo', '240', 'abc 123');
  await erik.getByText(/Din plats reserveras i\s*5 minuter/).waitFor();
  const t = await erik.getByTestId('nedrakning').textContent();
  if (!/^[45]:\d\d$/.test(t)) fail(`Nedräkningen visar ${t}`);
  await erik.screenshot({ path: S + '03-qr.png', fullPage: true });
  log(`Förare fick QR-kod och nedräkning (${t}) med OBS om 5 minuter: OK`);

  // ── Crew: skannar och godkänner ──
  await crewScan(admin, erikCode);
  const card = admin.getByTestId('betalning');
  await card.getByText('ABC123').waitFor();
  await card.getByText('300 kr').waitFor();
  await card.getByText('Volvo 240').waitFor();
  await card.getByText('Nattugglan').waitFor();
  if (await card.getByText('Erik').count()) fail('Crew ser förarens namn i stället för alias');
  await admin.screenshot({ path: S + '04-skannad.png' });
  await admin.getByRole('button', { name: 'Godkänn' }).click();
  await admin.getByText('Nattugglan är med. Betalningen är godkänd.').waitFor();
  await admin.keyboard.press('Escape');
  await admin.getByTestId('statistik').getByText('270 kr').waitFor();
  log('Crew skannade och godkände, potten 270 kr (300 kr minus 10 %): OK');

  // Föraren ser det direkt, utan att ladda om.
  await erik.getByText('Du är med!').waitFor({ timeout: 15000 });
  if ((await erik.getByTestId('prispott').textContent()).trim() !== '270 kr') fail('Potten uppdaterades inte live hos föraren');
  await erik.screenshot({ path: S + '05-med.png', fullPage: true });
  log('Föraren ser "Du är med!" och potten 270 kr live: OK');

  // ── Sara: anmäler sig, crew nekar ──
  const sara = await login(browser, 'sara', mobile);
  await sara.goto(`${BASE}/tavlingar`);
  await sara.getByRole('link', { name: new RegExp(name) }).click();
  const saraCode = await join(sara, 'Saab', '900', 'XYZ-789');
  await crewScan(admin, saraCode);
  await admin.getByRole('button', { name: 'Neka' }).click();
  await admin.getByText('Betalningen för Gatlyktan nekades.').waitFor();
  await admin.keyboard.press('Escape');
  await sara.getByText('Betalningen nekades').waitFor({ timeout: 15000 });
  log('Crew nekade, föraren ser det och har ingen plats: OK');

  // Samma kod igen går inte att godkänna.
  await crewScan(admin, saraCode);
  if (await admin.getByRole('button', { name: 'Godkänn' }).count()) fail('Nekad anmälan kan godkännas igen');
  await admin.keyboard.press('Escape');

  // En förfalskad kod avvisas.
  await admin.getByRole('button', { name: 'Skanna betalning' }).first().click();
  await admin.getByLabel('Eller klistra in koden').fill(saraCode.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')));
  await admin.getByRole('button', { name: 'Sök upp' }).click();
  await admin.getByText('Det här är ingen giltig betalningskod.').waitFor();
  await admin.keyboard.press('Escape');
  log('Redan avgjord och förfalskad kod kan inte godkännas: OK');

  await admin.getByRole('table').getByText('ABC123').waitFor();

  // Sara anmäler sig igen och betalar.
  await sara.reload();
  const saraCode2 = await join(sara, 'Saab', '900', 'XYZ-789');
  await crewScan(admin, saraCode2);
  await admin.getByRole('button', { name: 'Godkänn' }).click();
  await admin.getByText('Gatlyktan är med. Betalningen är godkänd.').waitFor();
  await admin.keyboard.press('Escape');
  await erik.getByTestId('startlista').getByText('Gatlyktan').waitFor({ timeout: 15000 });
  log('Startlistan visar alias live: OK');

  // ── Utslagsträd: stäng anmälan, lotta, för in resultat ──
  await admin.getByRole('button', { name: 'Stäng anmälan' }).click();
  await admin.getByRole('button', { name: 'Lotta utslagsträd' }).click();
  const heat = admin.getByRole('button', { name: /^Resultat: / });
  await heat.waitFor();
  await erik.getByText('Utslagsträd').first().waitFor({ timeout: 15000 });
  await admin.screenshot({ path: S + '06-lottad.png', fullPage: true });
  await heat.click();
  await admin.getByRole('radio', { name: /Nattugglan/ }).check();
  await admin.getByRole('button', { name: 'Spara resultat' }).click();
  await admin.getByTestId('leaderboard').getByText('Vinnare').filter({ visible: true }).first().waitFor();
  log('Crew lottade utslagsträdet och förde in resultat: OK');

  // Leaderboarden uppdateras live hos föraren – med alias, aldrig namn.
  const lb = erik.getByTestId('leaderboard');
  await lb.getByText('Vinnare').filter({ visible: true }).first().waitFor({ timeout: 15000 });
  const first = await lb.locator('tbody tr').first().textContent();
  if (!/Nattugglan/.test(first) || !/100/.test(first)) fail(`Fel etta på leaderboarden: ${first}`);
  const all = await lb.textContent();
  if (/Erik|Sara|Johansson|Lind|ABC123|XYZ789/.test(all)) fail(`Namn eller reg.nr på leaderboarden: ${all}`);
  await lb.scrollIntoViewIfNeeded();
  await erik.screenshot({ path: S + '07-leaderboard.png' });
  await admin.screenshot({ path: S + '08-admin.png', fullPage: true });
  log('Leaderboarden uppdaterades live hos föraren, 100 poäng för vinsten, bara alias syns: OK');

  // Årets leaderboard samlar poängen per alias.
  await erik.goto(`${BASE}/tavlingar/topplista`);
  const year = erik.getByTestId('arets-leaderboard');
  await year.waitFor();
  const top = await year.locator('tbody tr').first().textContent();
  if (!/Nattugglan/.test(top) || !/100/.test(top)) fail(`Fel etta på årets leaderboard: ${top}`);
  await erik.screenshot({ path: S + '09-arets.png' });
  log('Årets leaderboard visar Nattugglan med 100 poäng: OK');

  // ── Tävlingens infokanal: de som har betalat läser, admin skriver. Publiken ser den inte. ──
  await erik.goto(compUrl);
  const channelLink = erik.getByTestId('tavlingskanal');
  await channelLink.waitFor({ timeout: 15000 });
  const channelHref = await channelLink.getAttribute('href');
  const kalle = await login(browser, 'kalle');
  const kalleSees = await kalle.evaluate(async (n) => (await (await fetch('/api/channels')).json()).categories
    .some((c) => c.channels.some((ch) => ch.name === n)), name);
  if (kalleSees) fail('Publiken ser infokanalen');
  await admin.goto(`${BASE}${channelHref}`);
  await setupKeys(admin);
  await admin.waitForSelector('textarea#meddelande', { timeout: 60000 });
  await channelLink.click();
  await setupKeys(erik);
  await erik.waitForSelector(`h1:has-text("${name}")`, { timeout: 60000 });
  const info = `Samling vid porten 20:45 ${Date.now()}`;
  await admin.locator('textarea#meddelande').fill(info);
  await admin.keyboard.press('Enter');
  await erik.waitForSelector(`text=${info}`, { timeout: 60000 });
  if (await erik.locator('textarea#meddelande').count()) fail('Föraren kan skriva i infokanalen');
  await erik.screenshot({ path: S + '08-infokanal.png' });
  log('Infokanalen: betald förare läser, admin skriver, publiken ser den inte: OK');

  // Admin kryssar i "publiken": Kalle får kanalen i sin kanallista direkt.
  await admin.goto(compAdminUrl);
  await admin.getByRole('button', { name: 'Ändra' }).first().click();
  await admin.getByLabel('Skicka även till publiken (Kvällslista och Säsongslista)').check();
  await admin.getByRole('button', { name: 'Spara ändringar' }).click();
  await kalle.getByRole('link', { name: new RegExp(name) }).waitFor({ timeout: 15000 });
  await kalle.screenshot({ path: S + '09-publik-ser-kanalen.png' });
  log('Med "Skicka även till publiken" ser Kvällslista kanalen: OK');

  // ── Platsutskick från eventet: hamnar bara i tävlingskanalen ──
  await admin.goto(compAdminUrl);
  await admin.getByRole('button', { name: 'Ny plats' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: /^GKN/ }).click();
  await admin.getByTestId('vem-far-platsen').getByText('i Kvällslista och i Säsongslista', { exact: false }).waitFor();
  await admin.screenshot({ path: S + '10-ny-plats.png' });
  await admin.getByRole('button', { name: 'Släpp för deltagare och publik direkt' }).click();
  await admin.getByText('Gäller nu. Publiken ser den.').waitFor({ timeout: 15000 });
  await erik.goto(`${BASE}${channelHref}`);
  const panel = erik.getByRole('region', { name: 'Var racet är' });
  await panel.getByText('Exempelvägen 1, Trestad').waitFor({ timeout: 15000 });
  await erik.screenshot({ path: S + '11-plats-i-kanalen.png' });
  // Inte i Förarlista.
  const forarlista = await erik.evaluate(async () => (await (await fetch('/api/race/releases?list=forare')).json()).current);
  if (forarlista && forarlista.name === 'GKN') fail('Tävlingens plats syns i Förarlista');
  // Publiken (Kvällslista) ser den, eftersom rutan för publiken är ikryssad.
  const kvallPlats = await kalle.evaluate(async () => (await (await fetch('/api/race/releases?list=kvall')).json()).current);
  if (!kvallPlats || kvallPlats.name !== 'GKN') fail('Tävlingens plats syns inte i Kvällslista fast publiken är ikryssad');
  log('Ny plats från eventet: tävlingskanalen och Kvällslista, aldrig Förarlista: OK');

  // ── Läckskyddet: platsen kan inte skrivas i en allmän kanal eller ett direktmeddelande ──
  // Erik har mobilstorlek här, så kanallistan är dold. Gå direkt till kanalen.
  const fordon = await erik.evaluate(async () => (await (await fetch('/api/channels')).json()).categories.flatMap((c) => c.channels).find((c) => c.name === 'Fordonsfrågor').id);
  await erik.goto(`${BASE}/kanal/${fordon}`);
  await erik.waitForSelector('textarea#meddelande', { timeout: 60000 });
  for (const [text, why] of [
    ['Vi kör på GKN ikväll', 'Meddelandet nämner en plats som har släppts.'],
    ['Adressen är exempelvägen 1', 'Meddelandet nämner en plats som har släppts.'],
    ['kolla https://maps.app.goo.gl/annan123', 'Meddelandet innehåller en kartlänk.'],
    ['vi ses på 57.7089, 11.9746', 'Meddelandet innehåller koordinater.'],
  ]) {
    await erik.locator('textarea#meddelande').fill(text);
    await erik.keyboard.press('Enter');
    await erik.getByTestId('platslacka').getByText(why).waitFor();
    if ((await erik.locator('textarea#meddelande').inputValue()) !== text) fail('Texten försvann ur rutan');
    if (await erik.locator('[data-event-id^="$"]', { hasText: text }).count()) fail(`Skickades ändå: ${text}`);
  }
  await erik.screenshot({ path: S + '12-lackskydd.png' });
  const okText = `Vem kommer ikväll ${Date.now()}?`;
  await erik.locator('textarea#meddelande').fill(okText);
  await erik.keyboard.press('Enter');
  await erik.locator('[data-event-id^="$"]', { hasText: okText }).waitFor({ timeout: 30000 });
  log('Läckskyddet stoppar platsnamn, adress, kartlänk och koordinater i allmänna kanaler, vanliga meddelanden går fram: OK');

  await erik.getByRole('button', { name: 'Öppna menyn' }).click();
  await erik.getByRole('button', { name: 'Nytt meddelande' }).click();
  await erik.getByPlaceholder('Sök på namn eller användarnamn').fill('Säsongaren');
  await erik.getByRole('button', { name: /Säsongaren/ }).click();
  await erik.waitForURL(/\/samtal\//);
  await erik.locator('textarea#meddelande').fill('Hamnen eller GKN?');
  await erik.keyboard.press('Enter');
  await erik.getByTestId('platslacka').waitFor();
  if (await erik.getByTestId('vantande').count()) fail('Platsen lades i kö för att skickas');
  log('Läckskyddet gäller också direktmeddelanden: OK');

  // ── Administratörer är undantagna från läckskyddet ──
  const fordonAdmin = await admin.evaluate(async () => (await (await fetch('/api/channels')).json()).categories.flatMap((c) => c.channels).find((c) => c.name === 'Fordonsfrågor').id);
  await admin.goto(`${BASE}/kanal/${fordonAdmin}`);
  await admin.waitForSelector('textarea#meddelande', { timeout: 60000 });
  const manual = `GKN Exempelvägen 1 https://maps.app.goo.gl/exempelGKN 57.7089, 11.9746 (${Date.now()})`;
  await admin.locator('textarea#meddelande').fill(manual);
  await admin.keyboard.press('Enter');
  await admin.locator('[data-event-id^="$"]', { hasText: manual }).waitFor({ timeout: 30000 });
  if (await admin.getByTestId('platslacka').count()) fail('Läckskyddet stoppade administratören');
  log('Administratören kan dela plats, kartlänk och koordinater för hand: OK');

  // ── POLIS-larm: en knapp, bilden går till alla infokanaler ──
  // Publiken (Kalle) har chatten igång innan larmet går, så att hans enhet får nyckeln.
  const kvall = await kalle.evaluate(async () => (await (await fetch('/api/channels')).json()).categories.flatMap((c) => c.channels).find((c) => c.infoList === 'kvall').id);
  await kalle.goto(`${BASE}/kanal/${kvall}`);
  await setupKeys(kalle);
  await kalle.getByRole('heading', { name: 'Kvällslista' }).waitFor({ timeout: 60000 });
  if (await kalle.getByTestId('polis-knapp').count()) fail('Publiken har POLIS-knappen');
  await erik.goto(`${BASE}${channelHref}`);
  await erik.getByRole('region', { name: 'Var racet är' }).waitFor({ timeout: 30000 });
  if (await erik.getByTestId('polis-knapp').count()) fail('Föraren har POLIS-knappen');
  await admin.goto(`${BASE}${channelHref}`);
  await admin.getByTestId('polis-knapp').click();
  const larm = admin.getByRole('dialog');
  const targets = larm.getByRole('list', { name: 'Kanaler som får larmet' });
  for (const ch of ['Förarlista', 'Kvällslista', 'Säsongslista', name]) await targets.getByText(ch, { exact: true }).waitFor();
  if (await targets.getByText('Fordonsfrågor').count()) fail('Larmet går till en allmän kanal');
  await admin.screenshot({ path: S + '13-polis.png' });
  await larm.getByRole('button', { name: 'Skicka POLIS-larm' }).click();
  await larm.getByRole('button', { name: 'Klar' }).waitFor({ timeout: 60000 });
  if (await larm.getByLabel('Kunde inte skickas').count()) fail('Larmet kom inte fram till alla kanaler');
  await larm.getByRole('button', { name: 'Klar' }).click();
  // Föraren ser bilden i tävlingskanalen, publiken i Kvällslista.
  await erik.reload();
  await erik.getByTestId('bilaga-bild').first().waitFor({ timeout: 60000 });
  await erik.screenshot({ path: S + '14-polis-hos-foraren.png' });
  await kalle.getByTestId('bilaga-bild').first().waitFor({ timeout: 60000 });
  log('POLIS-larmet gick till Förarlista, Kvällslista, Säsongslista och tävlingskanalen, inte till allmänna kanaler: OK');

  // ── Johan: verifierad men inte förare – ser inga tävlingar ──
  const johan = await login(browser, 'johan');
  if (await johan.getByRole('link', { name: 'Tävlingar' }).count()) fail('Johan ser Tävlingar utan förarroll');
  const status = await johan.evaluate(async () => (await fetch('/api/competitions')).status);
  if (status !== 403) fail(`/api/competitions gav ${status} för johan`);
  log('Utan förarroll syns inga tävlingar, inte heller via API:t: OK');

  for (const p of [admin, erik, sara, johan, kalle]) if (p.errors.length) log('Sidfel:', p.errors.slice(0, 3));
  await browser.close();
  log('Klart.');
})().catch((e) => { console.error(e); process.exit(1); });

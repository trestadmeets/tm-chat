// Appen på hemskärmen: guiden efter inloggning (iPhone eller Android), "Kom ihåg mig" och notisinställningarna.
const { chromium, devices } = require('playwright');
const { BASE, shot } = require('./common.cjs');
const S = shot('appen-');
const log = (...a) => console.log(...a);
const fail = (m) => { throw new Error(m); };

async function login(ctx, username, remember) {
  // Guiden döljs för automatiserade webbläsare; här ska den synas.
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${BASE}/logga-in`);
  await page.waitForSelector('button:has-text("Logga in"):not([disabled])');
  await page.getByLabel('Användarnamn').fill(username);
  await page.getByLabel('Lösenord').fill('utveckling-1234');
  const box = page.getByRole('checkbox', { name: /Kom ihåg mig/ });
  if (await box.isChecked()) fail('Kom ihåg mig är ikryssad från början');
  if (remember) await box.check();
  await page.getByRole('button', { name: 'Logga in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/logga-in'));
  return page;
}
const sessionCookie = async (ctx) => (await ctx.cookies()).find((c) => c.name.endsWith('tm_session'));

(async () => {
  const browser = await chromium.launch();

  // ── iPhone, utan "kom ihåg mig" ──
  const phone = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
  const p = await login(phone, 'erik', false);
  const c1 = await sessionCookie(phone);
  if (!c1 || c1.expires !== -1) fail(`Utan kom ihåg mig ska kakan försvinna när webbläsaren stängs (expires ${c1?.expires})`);
  log('Utan kom ihåg mig: kakan gäller bara tills webbläsaren stängs: OK');

  const guide = p.getByRole('dialog', { name: 'Lägg appen på hemskärmen' });
  await guide.waitFor({ timeout: 15000 });
  if ((await guide.getByRole('radio', { name: 'iPhone' }).getAttribute('aria-checked')) !== 'true') fail('iPhone är inte förvald på en iPhone');
  await guide.getByText('Lägg till på hemskärmen').waitFor();
  await guide.getByText('Safari').first().waitFor();
  await p.screenshot({ path: S + '01-guide-iphone.png' });
  await guide.getByRole('radio', { name: 'Android' }).click();
  await guide.getByText('Installera app', { exact: false }).first().waitFor();
  if (await guide.getByText('Dela', { exact: true }).count()) fail('Android visar iPhone-steg');
  await p.screenshot({ path: S + '02-guide-android.png' });
  log('Guiden efter inloggning: rätt steg för iPhone och för Android: OK');

  await guide.getByRole('button', { name: 'Inte nu' }).click();
  await guide.waitFor({ state: 'detached' });
  await p.reload();
  await p.waitForTimeout(1500);
  if (await guide.count()) fail('Guiden visas igen efter omladdning');

  await p.goto(`${BASE}/installningar/notiser`);
  await p.getByText('På iPhone kommer notiserna bara till appen på hemskärmen').waitFor();
  await p.screenshot({ path: S + '03-notiser-iphone.png' });
  log('Notiser i Safari på iPhone: hänvisar till hemskärmen: OK');

  // ── Dator, med "kom ihåg mig" ──
  const desk = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 });
  const d = await login(desk, 'sara', true);
  const c2 = await sessionCookie(desk);
  const days = (c2.expires * 1000 - Date.now()) / 86400000;
  if (days < 29 || days > 31) fail(`Med kom ihåg mig ska kakan gälla i 30 dagar (${days.toFixed(1)})`);
  log('Kom ihåg mig: inloggningen gäller i 30 dagar: OK');
  await d.getByRole('navigation', { name: 'Huvudmeny' }).waitFor();
  await d.waitForTimeout(1500);
  if (await d.getByRole('dialog', { name: 'Lägg appen på hemskärmen' }).count()) fail('Guiden visas på en dator');
  log('Guiden visas inte på en dator: OK');

  await d.goto(`${BASE}/installningar/notiser`);
  await d.getByRole('heading', { name: 'Vad du får notiser om' }).waitFor();
  const other = d.locator('[role="switch"][aria-label="Övriga kanaler"]:not([disabled])');
  await other.waitFor();
  if ((await other.getAttribute('aria-checked')) !== 'false') fail('Övriga kanaler ska vara avstängt från början');
  await other.click();
  await d.waitForFunction(async () => (await (await fetch('/api/push/settings')).json()).settings.kanaler === true);
  await d.reload();
  // Brytarna är avstängda tills inställningarna har hämtats.
  await d.locator('[role="switch"][aria-label="Övriga kanaler"][aria-checked="true"]:not([disabled])').waitFor({ timeout: 10000 })
    .catch(() => fail('Inställningen sparades inte'));
  await d.screenshot({ path: S + '04-notiser.png' });
  log('Notisinställningarna sparas: OK');

  // ── Skydd: text kan inte markeras eller kopieras, ingen högerklicksmeny, utskrift tom ──
  await d.goto(`${BASE}/`);
  await d.getByRole('navigation', { name: 'Huvudmeny' }).waitFor();
  const guard = await d.evaluate(() => {
    const el = document.querySelector('.skyddad');
    const target = [...document.querySelectorAll('.skyddad a, .skyddad p, .skyddad span')].find((n) => n.textContent.trim()) || el;
    const copy = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
    target.dispatchEvent(copy);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    target.dispatchEvent(menu);
    return { finns: !!el, select: getComputedStyle(target).userSelect, kopiaStoppad: copy.defaultPrevented, menyStoppad: menu.defaultPrevented, vattenstampel: !!document.querySelector('.vattenstampel') };
  });
  if (!guard.finns || guard.select !== 'none' || !guard.kopiaStoppad || !guard.menyStoppad || !guard.vattenstampel) fail(`Skyddet saknas: ${JSON.stringify(guard)}`);
  await d.emulateMedia({ media: 'print' });
  if (await d.locator('.skyddad').isVisible()) fail('Utskrift visar innehållet');
  await d.emulateMedia({ media: 'screen' });
  // Det man själv skriver går att markera.
  await d.goto(`${BASE}/installningar`);
  const alias = d.getByLabel('Alias');
  if ((await alias.evaluate((n) => getComputedStyle(n).userSelect)) === 'none') fail('Fält kan inte markeras');
  // Svart ruta när appen inte är i förgrunden.
  await d.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await d.getByTestId('dolt-innehall').waitFor();
  const bg = await d.getByTestId('dolt-innehall').evaluate((n) => getComputedStyle(n).backgroundColor);
  if (bg !== 'rgb(0, 0, 0)') fail(`Rutan är inte svart: ${bg}`);
  await d.screenshot({ path: S + '05-svart-ruta.png' });
  await d.getByTestId('dolt-innehall').click();
  log('Skydd: ingen kopiering, högerklick eller utskrift, vattenstämpel, svart ruta i bakgrunden: OK');

  const errors = [...p.errors, ...d.errors];
  if (errors.length) log('Sidfel:', errors.slice(0, 3));
  await browser.close();
  log('KLART');
})().catch((e) => { console.error('FEL:', e); process.exit(1); });

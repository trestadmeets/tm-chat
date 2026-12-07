/**
 * Anonyma omröstningar: bara administratörer skapar, en röstbiljett per person, rösten skickas utan
 * inloggning och kan inte kopplas till personen. Servern sparar bara chiffertext.
 */
import { webcrypto } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blindToken, bytesToB64u, tokenHash, unblind, type BlindKey, type RoleKey } from '@tm/shared';
import { call, createCtx, makeUser, sessionFor, type Auth, type Ctx } from './helpers';

let ctx: Ctx;
let admin: Auth;
let channelId: string;
let pollKey: CryptoKey;

beforeAll(async () => {
  ctx = await createCtx();
  admin = await sessionFor(ctx, await makeUser(ctx, 'rostadmin', { roles: ['administrator'] }));
  const [c] = await ctx.sql<{ id: string }[]>`SELECT id FROM channels WHERE name = 'Förarlista'`;
  channelId = c!.id;
  pollKey = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
});
afterAll(() => ctx?.close());

async function person(name: string, roles: RoleKey[] = ['forare']) {
  const id = await makeUser(ctx, name, { roles });
  return { id, auth: await sessionFor(ctx, id) };
}
async function createPoll(optionCount = 3) {
  const r = await call(ctx, admin, 'POST', '/polls', { channelId, optionCount, durationMinutes: 60 });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().poll as { id: string; key: BlindKey };
}
/** Det klienten gör: blindad biljett med inloggning, sedan krypterad röst utan inloggning. */
async function vote(auth: Auth, poll: { id: string; key: BlindKey }, option: number) {
  const { token, r, blinded } = await blindToken(poll.id, poll.key);
  const t = await call(ctx, auth, 'POST', `/polls/${poll.id}/token`, { blinded });
  if (t.statusCode !== 200) return t;
  const signature = await unblind(poll.id, poll.key, token, r, t.json().signature);
  const hash = await tokenHash(token);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const plain = new Uint8Array(16); plain[0] = option;
  const ct = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(hash) }, pollKey, plain));
  const res = await call(ctx, null, "POST", `/polls/${poll.id}/ballots`, { token: bytesToB64u(token), signature, iv: bytesToB64u(iv), ciphertext: bytesToB64u(ct) });
  return res;
}

describe('Omröstningar', () => {
  it('bara administratörer kan skapa omröstningar', async () => {
    const d = await person('rost-forare');
    expect((await call(ctx, d.auth, 'POST', '/polls', { channelId, optionCount: 2, durationMinutes: 60 })).statusCode).toBe(403);
    const mod = await person('rost-moderator', ['moderator']);
    expect((await call(ctx, mod.auth, 'POST', '/polls', { channelId, optionCount: 2, durationMinutes: 60 })).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', '/polls', { channelId, optionCount: 11, durationMinutes: 60 })).statusCode).toBe(400);
    // Frågan och alternativen tas aldrig emot av servern.
    expect((await call(ctx, admin, 'POST', '/polls', { channelId, optionCount: 2, durationMinutes: 60, question: 'Hemligt?' })).statusCode).toBe(400);
    // Inte heller som superanvändare i databasen kan någon utan behörighet skapa en.
    await expect(ctx.sql`INSERT INTO polls (channel_id, created_by, option_count, closes_at, key_n, key_e, private_key_enc)
      VALUES (${channelId}, ${d.id}, 2, now() + interval '1 hour', 'x', 'AQAB', '\\x00')`).rejects.toThrow(/Bara administratörer/);
    const p = await createPoll();
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'omrostning.skapad' AND after->>'pollId' = ${p.id}`;
    expect(log!.n).toBe(1);
  });

  it('en röst per person, anonymt, och servern har bara chiffertext', async () => {
    const p = await createPoll();
    const a = await person('rost-a');
    const b = await person('rost-b');
    expect((await vote(a.auth, p, 1)).statusCode).toBe(201);
    expect((await vote(b.auth, p, 2)).statusCode).toBe(201);
    // Andra försöket: ingen ny biljett.
    const again = await vote(a.auth, p, 0);
    expect(again.statusCode).toBe(409);

    // Ingen koppling mellan person och röst i databasen.
    const cols = await ctx.sql<{ column: string }[]>`SELECT column_name AS column FROM information_schema.columns WHERE table_name = 'poll_ballots'`;
    expect(cols.map((c) => c.column).sort()).toEqual(['ciphertext', 'iv', 'poll_id', 'token_hash']);
    const tokenCols = await ctx.sql<{ column: string }[]>`SELECT column_name AS column FROM information_schema.columns WHERE table_name = 'poll_tokens'`;
    expect(tokenCols.map((c) => c.column).sort()).toEqual(['poll_id', 'user_id']);

    // Den som kan läsa kanalen ser rösterna, krypterade, och räknar själv.
    const ballots = (await call(ctx, a.auth, 'GET', `/polls/${p.id}/ballots`)).json().ballots as { tokenHash: string; iv: string; ciphertext: string }[];
    expect(ballots).toHaveLength(2);
    const { b64uToBytes } = await import('@tm/shared');
    const counts = [0, 0, 0];
    for (const x of ballots) {
      const plain = new Uint8Array(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: b64uToBytes(x.iv), additionalData: new TextEncoder().encode(x.tokenHash) }, pollKey, b64uToBytes(x.ciphertext)));
      counts[plain[0]!]!++;
    }
    expect(counts).toEqual([0, 1, 1]);
    const v = (await call(ctx, a.auth, 'GET', `/polls/${p.id}`)).json().poll;
    expect(v).toMatchObject({ ballotCount: 2, tokenCount: 3 - 1, hasToken: true, open: true });
  });

  it('falska och återanvända biljetter avvisas, och fler röster än biljetter går inte', async () => {
    const p = await createPoll();
    const iv = 'AAAAAAAAAAAAAAAA';
    const ct = 'A'.repeat(43);
    // Påhittad signatur
    const fake = await call(ctx, null, 'POST', `/polls/${p.id}/ballots`, { token: bytesToB64u(new Uint8Array(32).fill(7)), signature: 'A'.repeat(342), iv, ciphertext: ct });
    expect(fake.statusCode).toBe(403);
    // En äkta biljett används bara en gång.
    const c = await person('rost-c');
    const { token, r, blinded } = await blindToken(p.id, p.key);
    const sig = await unblind(p.id, p.key, token, r, (await call(ctx, c.auth, 'POST', `/polls/${p.id}/token`, { blinded })).json().signature);
    const ballot = { token: bytesToB64u(token), signature: sig, iv, ciphertext: ct };
    expect((await call(ctx, null, 'POST', `/polls/${p.id}/ballots`, ballot)).statusCode).toBe(201);
    expect((await call(ctx, null, 'POST', `/polls/${p.id}/ballots`, ballot)).statusCode).toBe(409);
    // En biljett från en annan omröstning gäller inte här.
    const other = await createPoll();
    expect((await call(ctx, null, 'POST', `/polls/${other.id}/ballots`, ballot)).statusCode).toBe(403);
    // Databasen: aldrig fler röster än utdelade biljetter, och en röst kan inte ändras.
    await expect(ctx.sql`INSERT INTO poll_ballots (poll_id, token_hash, iv, ciphertext) VALUES (${p.id}, ${'x'.repeat(43)}, ${iv}, ${ct})`).rejects.toThrow(/Fler röster än/);
    await expect(ctx.sql`UPDATE poll_ballots SET ciphertext = ${ct.replace('A', 'B')} WHERE poll_id = ${p.id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM poll_tokens WHERE poll_id = ${p.id}`).rejects.toThrow();
  });

  it('den som inte kan läsa kanalen får ingen biljett och ser inte omröstningen', async () => {
    const p = await createPoll();
    const bas = await person('rost-bas', []);
    const verified = await makeUser(ctx, 'rost-verifierad', { verified: true });
    const v = await sessionFor(ctx, verified);
    for (const auth of [bas.auth, v]) {
      // Overifierad BAS stoppas redan av inloggningskravet (403), verifierad utan kanalen får 404.
      expect([403, 404]).toContain((await call(ctx, auth, 'GET', `/polls/${p.id}`)).statusCode);
      expect([403, 404]).toContain((await call(ctx, auth, 'GET', `/polls/${p.id}/ballots`)).statusCode);
      const { blinded } = await blindToken(p.id, p.key);
      expect([403, 404]).toContain((await call(ctx, auth, 'POST', `/polls/${p.id}/token`, { blinded })).statusCode);
    }
    await expect(ctx.sql`INSERT INTO poll_tokens (poll_id, user_id) VALUES (${p.id}, ${verified})`).rejects.toThrow(/inte rösta/);
  });

  it('en stängd omröstning tar inte emot röster och kan inte öppnas igen', async () => {
    const p = await createPoll();
    const d = await person('rost-sen');
    const { blinded } = await blindToken(p.id, p.key);
    const forare = await person('rost-stang');
    expect((await call(ctx, forare.auth, 'POST', `/polls/${p.id}/close`)).statusCode).toBe(403);
    expect((await call(ctx, admin, 'POST', `/polls/${p.id}/close`)).statusCode).toBe(200);
    expect((await call(ctx, d.auth, 'POST', `/polls/${p.id}/token`, { blinded })).statusCode).toBe(409);
    await expect(ctx.sql`UPDATE polls SET closed_at = NULL WHERE id = ${p.id}`).rejects.toThrow(/öppnas igen/);
    await expect(ctx.sql`DELETE FROM polls WHERE id = ${p.id}`).rejects.toThrow();
  });
});

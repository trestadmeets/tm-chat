/**
 * ENDAST FÖR UTVECKLING. Skapar några testkonton så att gränssnittet kan provas lokalt.
 * Vägrar köra när NODE_ENV=production. Kontona skapas via samma funktioner som i
 * produktion: alla får BAS, och roller tilldelas av superadmin "admin".
 */
import { createSql, withTx } from '../db';
import { createAccount } from '../services/accounts';
import { hashPassword } from '../services/passwords';

if (process.env.NODE_ENV === 'production') {
  console.error('dev-seed får aldrig köras i produktion.');
  process.exit(1);
}
const sql = createSql(process.env.DATABASE_URL!);
const PW = 'utveckling-1234';
try {
  const h = await hashPassword(PW);
  await withTx(sql, null, async (tx) => {
    if ((await tx`SELECT 1 FROM users LIMIT 1`).length) throw new Error('Databasen innehåller redan användare – dev-seed körs bara på en tom databas.');
    const admin = await createAccount(tx, { username: 'admin', displayName: 'Utvecklingsadmin', passwordHash: h });
    await tx`UPDATE user_verifications SET status = 'verifierad', changed_by = NULL, verified_at = now() WHERE user_id = ${admin}`;
    await tx`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${admin}, id, NULL FROM roles WHERE key = 'superadmin'`;

    const people = [
      ['erik', 'Erik Johansson'], ['sara', 'Sara Lind'], ['ali', 'Ali Hassan'], ['maja', 'Maja Berg'], ['johan', 'Johan Ek'],
    ] as const;
    const ids: Record<string, string> = {};
    for (const [u, n] of people) ids[u] = await createAccount(tx, { username: u, displayName: n, passwordHash: h });
    // johan: verifierad men utan roller. maja: väntar på verifiering och ser därför ingenting.
    for (const u of ['erik', 'sara', 'ali', 'johan']) {
      await tx`UPDATE user_verifications SET status = 'verifierad', changed_by = ${admin}, verified_at = now(), verified_by = ${admin} WHERE user_id = ${ids[u]!}`;
    }
    await tx`UPDATE user_verifications SET status = 'vantar_fysisk_verifiering', changed_by = ${admin} WHERE user_id = ${ids.maja!}`;
    const grant = (u: string, role: string) =>
      tx`INSERT INTO user_roles (user_id, role_id, granted_by) SELECT ${ids[u]!}, id, ${admin} FROM roles WHERE key = ${role}`;
    await grant('erik', 'forare'); await grant('erik', 'kvallslista'); await grant('erik', 'sasongslista');
    await grant('sara', 'forare'); await grant('sara', 'kvallslista');
    await grant('ali', 'moderator');
  });
  console.log(`Testkonton skapade: admin (superadmin), erik, sara, ali, maja, johan. Lösenord: ${PW}`);
  console.log('OBS: "admin" och "ali" måste aktivera tvåstegsverifiering vid första inloggningen.');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await sql.end();
}

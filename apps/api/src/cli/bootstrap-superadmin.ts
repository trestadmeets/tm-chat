/**
 * Skapar plattformens FÖRSTA superadmin. Fungerar bara när ingen superadmin finns
 * (databasen vägrar annars). Lösenordet visas en gång och måste bytas vid första inloggningen.
 *
 *   pnpm admin:bootstrap-superadmin --username anna --name "Anna Andersson" [--email anna@exempel.se]
 */
import { parseArgs } from 'node:util';
import { adminCreateUserBody } from '@tm/shared';
import { createSql, withTx } from '../db';
import { createAccount } from '../services/accounts';
import { hashPassword, temporaryPassword } from '../services/passwords';
import { audit } from '../services/audit';

const { values } = parseArgs({ options: { username: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' } } });
const input = adminCreateUserBody.safeParse({ username: values.username, displayName: values.name, email: values.email });
if (!input.success) {
  console.error('Ange --username och --name (och valfritt --email).');
  console.error(input.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL saknas'); process.exit(1); }

const sql = createSql(url);
try {
  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);
  await withTx(sql, null, async (tx) => {
    const exists = await tx`SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.key = 'superadmin' AND ur.revoked_at IS NULL`;
    if (exists.length) throw new Error('Det finns redan en superadmin. Nya administratörer utses i adminpanelen.');
    const id = await createAccount(tx, { ...input.data, passwordHash, mustChangePassword: true });
    await tx`UPDATE user_verifications SET status = 'verifierad', changed_by = NULL, verified_at = now(),
             note = 'Installationens första superadmin' WHERE user_id = ${id}`;
    await tx`INSERT INTO verification_events (user_id, performed_by, action, old_status, new_status, note)
             VALUES (${id}, NULL, 'verifiera', 'ej_verifierad', 'verifierad', 'Installationens första superadmin')`;
    await tx`INSERT INTO user_roles (user_id, role_id, granted_by, note)
             SELECT ${id}, id, NULL, 'Installationens första superadmin' FROM roles WHERE key = 'superadmin'`;
    await audit(tx, { actorId: null, action: 'system.forsta_superadmin', targetUserId: id });
  });
  console.log(`\nSuperadmin "${input.data.username}" skapad.`);
  console.log(`Tillfälligt lösenord (visas endast nu): ${password}`);
  console.log('Byt lösenord och aktivera tvåstegsverifiering vid första inloggningen.\n');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await sql.end();
}

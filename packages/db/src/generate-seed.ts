/**
 * Genererar migrations/0002_grunddata.sql från @tm/shared, så att behörigheter
 * och roller bara definieras på ett ställe. Kör: pnpm --filter @tm/db generate-seed
 * Innehåller ENDAST struktur – aldrig användare eller testbehörigheter.
 */
import { PERMISSIONS, ROLES, type RoleKey } from '@tm/shared';

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const out: string[] = [];
out.push('-- GENERERAD FIL – redigera inte för hand. Källa: packages/shared/src/permissions.ts');
out.push('-- Grunddata: behörigheter, roller, kanalkategorier och standardkanaler. Inga användare.\n');

out.push('INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES');
out.push(Object.entries(PERMISSIONS).map(([k, p]) =>
  `  (${q(k)}, ${q(p.label)}, ${q(p.category)}, ${p.grantRank}, ${p.requiresVerification})`).join(',\n') + ';\n');

out.push('INSERT INTO roles (key, name, rank, requires_verification, assign_permission) VALUES');
out.push(Object.entries(ROLES).map(([k, r]) =>
  `  (${q(k)}, ${q(r.name)}, ${r.rank}, ${r.requiresVerification}, ${r.assignPermission ? q(r.assignPermission) : 'NULL'})`).join(',\n') + ';\n');

out.push('INSERT INTO role_permissions (role_id, permission_id)');
out.push('SELECT r.id, p.id FROM (VALUES');
const pairs: string[] = [];
for (const [k, r] of Object.entries(ROLES)) for (const p of r.permissions) pairs.push(`  (${q(k)}, ${q(p)})`);
out.push(pairs.join(',\n'));
out.push(') AS v(role_key, perm_key) JOIN roles r ON r.key = v.role_key JOIN permissions p ON p.key = v.perm_key;\n');

type Access = { view?: boolean; read?: boolean; write?: boolean; moderate?: boolean };
const RW: Access = { view: true, read: true, write: true };
const RO: Access = { view: true, read: true };
const MOD: Access = { view: true, read: true, write: true, moderate: true };
const staff: Partial<Record<RoleKey, Access>> = { administrator: MOD, superadmin: MOD };

const categories: { name: string; channels: { name: string; description: string; access: Partial<Record<RoleKey, Access>> }[] }[] = [
  {
    name: 'ALLMÄNT',
    channels: [
      { name: 'Fordonsfrågor', description: 'Allmänna frågor om fordon – öppen för alla.', access: { bas: RW, moderator: MOD, ...staff } },
      { name: 'Bilbyggen', description: 'Visa upp och diskutera projekt.', access: { bas: RW, moderator: MOD, ...staff } },
      { name: 'Bilvård och styling', description: 'Rekond, folie, fälgar och utseende.', access: { bas: RW, moderator: MOD, ...staff } },
      { name: 'Biljud och elektronik', description: 'Ljudsystem, belysning och elektronik.', access: { bas: RW, moderator: MOD, ...staff } },
      { name: 'Teknik och felsökning', description: 'Hjälp med fel och tekniska problem.', access: { bas: RW, moderator: MOD, ...staff } },
      { name: 'Köp och sälj', description: 'Annonser för delar och fordon.', access: { bas: RW, moderator: MOD, ...staff } },
    ],
  },
  {
    name: 'INTERNT',
    channels: [
      { name: 'Förarlista', description: 'Förarlistan. Endast administratörer skriver.', access: { forare: RO, ...staff } },
      { name: 'Intern information', description: 'Information till förare. Endast administratörer skriver.', access: { forare: RO, ...staff } },
      { name: 'Kvällslista', description: 'Kvällslistan. Endast administratörer skriver.', access: { kvallslista: RO, ...staff } },
      { name: 'Säsongslista', description: 'Säsongslistan. Endast administratörer skriver.', access: { sasongslista: RO, ...staff } },
    ],
  },
  {
    name: 'ADMIN',
    channels: [
      { name: 'Administratörschatt', description: 'Endast administratörer.', access: { ...staff } },
      { name: 'Moderatorchatt', description: 'Moderatorer och administratörer.', access: { moderator: RW, ...staff } },
    ],
  },
];

out.push('INSERT INTO channel_categories (name, sort_order) VALUES');
out.push(categories.map((c, i) => `  (${q(c.name)}, ${i + 1})`).join(',\n') + ';\n');

for (const c of categories) {
  c.channels.forEach((ch, i) => {
    out.push(`WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, ${q(ch.name)}, ${q(ch.description)}, ${i + 1} FROM channel_categories WHERE name = ${q(c.name)} RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
${Object.entries(ch.access).map(([rk, a]) => `  (${q(rk)}, ${!!a!.view}, ${!!a!.read}, ${!!a!.write}, ${!!a!.moderate})`).join(',\n')}
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;\n`);
  });
}

process.stdout.write(out.join('\n'));

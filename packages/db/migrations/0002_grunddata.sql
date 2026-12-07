-- GENERERAD FIL – redigera inte för hand. Källa: packages/shared/src/permissions.ts
-- Grunddata: behörigheter, roller, kanalkategorier och standardkanaler. Inga användare.

INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('profile.edit_own', 'Redigera egen profil', 'grund', 80, true),
  ('dm.send', 'Skicka direktmeddelanden', 'grund', 80, true),
  ('group.create_private', 'Skapa privata gruppchattar', 'grund', 80, true),
  ('driver.self.view', 'Se egen förarinformation', 'forare', 80, true),
  ('driver.registry.view', 'Se förarregistret', 'forare', 80, true),
  ('evening.view', 'Se kvällslistan', 'listor', 80, true),
  ('season.view', 'Se säsongslistan', 'listor', 80, true),
  ('competition.view', 'Se tävlingar', 'tavling', 80, true),
  ('competition.join', 'Anmäla sig till tävlingar', 'tavling', 80, true),
  ('competition.manage', 'Skapa och ändra tävlingar', 'tavling', 100, true),
  ('competition.payments', 'Godkänna och neka betalningar', 'tavling', 100, true),
  ('competition.results', 'Föra in resultat i tävlingar', 'tavling', 100, true),
  ('moderation.reports.handle', 'Hantera rapporter', 'moderering', 100, true),
  ('moderation.messages.redact', 'Ta bort meddelanden i tilldelade kanaler', 'moderering', 100, true),
  ('moderation.warnings.manage', 'Hantera varningar', 'moderering', 100, true),
  ('group.create_public', 'Skapa offentliga gruppchattar', 'moderering', 100, true),
  ('admin.panel.access', 'Öppna adminpanelen', 'admin', 100, true),
  ('user.view', 'Se användare', 'admin', 100, true),
  ('user.manage', 'Hantera användare', 'admin', 100, true),
  ('verification.manage', 'Hantera verifieringar', 'admin', 100, true),
  ('permission.override.manage', 'Hantera individuella behörigheter', 'admin', 100, true),
  ('channel.manage', 'Hantera kanaler', 'admin', 100, true),
  ('poll.create', 'Skapa omröstningar', 'admin', 100, true),
  ('race.manage', 'Släppa platser i race hubben', 'admin', 100, true),
  ('channel.wipe', 'Wipea en kanal', 'admin', 100, true),
  ('mention.everyone', 'Pinga roller och @alla', 'admin', 100, true),
  ('group.manage', 'Hantera gruppchattar', 'admin', 100, true),
  ('evening.manage', 'Hantera kvällslistan', 'admin', 100, true),
  ('season.manage', 'Hantera säsongslistan', 'admin', 100, true),
  ('driver.registry.manage', 'Hantera förarregistret', 'admin', 100, true),
  ('driver.sensitive.read', 'Se registreringsnummer och kontaktuppgifter', 'admin', 100, true),
  ('driver.notes.read', 'Se interna föraranteckningar', 'admin', 100, true),
  ('invitation.manage', 'Hantera inbjudningar', 'admin', 100, true),
  ('audit.view', 'Se revisionsloggen', 'admin', 100, true),
  ('stats.view', 'Se statistik', 'admin', 100, true),
  ('settings.platform.manage', 'Hantera plattformsinställningar', 'admin', 100, true),
  ('role.assign.forare', 'Tilldela/ta bort FÖRARE', 'roller', 100, true),
  ('role.assign.kvallslista', 'Tilldela/ta bort KVÄLLSLISTA', 'roller', 100, true),
  ('role.assign.sasongslista', 'Tilldela/ta bort SÄSONGSLISTA', 'roller', 100, true),
  ('role.assign.moderator', 'Tilldela/ta bort MODERATOR', 'roller', 100, true),
  ('role.assign.administrator', 'Tilldela/ta bort ADMINISTRATÖR', 'roller', 100, true),
  ('role.assign.superadmin', 'Tilldela/ta bort SUPERADMIN', 'roller', 100, true),
  ('settings.security.manage', 'Hantera säkerhetsinställningar', 'system', 100, true),
  ('settings.system.manage', 'Hantera systemkonfiguration', 'system', 100, true);

INSERT INTO roles (key, name, rank, requires_verification, assign_permission) VALUES
  ('bas', 'BAS', 0, false, NULL),
  ('forare', 'FÖRARE', 10, true, 'role.assign.forare'),
  ('kvallslista', 'KVÄLLSLISTA', 10, true, 'role.assign.kvallslista'),
  ('sasongslista', 'SÄSONGSLISTA', 10, true, 'role.assign.sasongslista'),
  ('moderator', 'MODERATOR', 50, true, 'role.assign.moderator'),
  ('administrator', 'ADMINISTRATÖR', 80, true, 'role.assign.administrator'),
  ('superadmin', 'SUPERADMIN', 100, true, 'role.assign.superadmin');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM (VALUES
  ('bas', 'profile.edit_own'),
  ('bas', 'dm.send'),
  ('bas', 'group.create_private'),
  ('forare', 'driver.self.view'),
  ('forare', 'driver.registry.view'),
  ('forare', 'competition.view'),
  ('forare', 'competition.join'),
  ('moderator', 'moderation.reports.handle'),
  ('moderator', 'moderation.messages.redact'),
  ('moderator', 'moderation.warnings.manage'),
  ('moderator', 'admin.panel.access'),
  ('moderator', 'group.create_public'),
  ('administrator', 'driver.registry.view'),
  ('administrator', 'evening.view'),
  ('administrator', 'season.view'),
  ('administrator', 'moderation.reports.handle'),
  ('administrator', 'moderation.messages.redact'),
  ('administrator', 'moderation.warnings.manage'),
  ('administrator', 'admin.panel.access'),
  ('administrator', 'group.create_public'),
  ('administrator', 'user.view'),
  ('administrator', 'user.manage'),
  ('administrator', 'verification.manage'),
  ('administrator', 'permission.override.manage'),
  ('administrator', 'channel.manage'),
  ('administrator', 'group.manage'),
  ('administrator', 'mention.everyone'),
  ('administrator', 'poll.create'),
  ('administrator', 'race.manage'),
  ('administrator', 'channel.wipe'),
  ('administrator', 'evening.manage'),
  ('administrator', 'season.manage'),
  ('administrator', 'driver.registry.manage'),
  ('administrator', 'driver.sensitive.read'),
  ('administrator', 'driver.notes.read'),
  ('administrator', 'invitation.manage'),
  ('administrator', 'audit.view'),
  ('administrator', 'stats.view'),
  ('administrator', 'settings.platform.manage'),
  ('administrator', 'competition.view'),
  ('administrator', 'competition.manage'),
  ('administrator', 'competition.payments'),
  ('administrator', 'competition.results'),
  ('administrator', 'role.assign.forare'),
  ('administrator', 'role.assign.kvallslista'),
  ('administrator', 'role.assign.sasongslista'),
  ('administrator', 'role.assign.moderator'),
  ('superadmin', 'driver.registry.view'),
  ('superadmin', 'evening.view'),
  ('superadmin', 'season.view'),
  ('superadmin', 'moderation.reports.handle'),
  ('superadmin', 'moderation.messages.redact'),
  ('superadmin', 'moderation.warnings.manage'),
  ('superadmin', 'admin.panel.access'),
  ('superadmin', 'group.create_public'),
  ('superadmin', 'user.view'),
  ('superadmin', 'user.manage'),
  ('superadmin', 'verification.manage'),
  ('superadmin', 'permission.override.manage'),
  ('superadmin', 'channel.manage'),
  ('superadmin', 'group.manage'),
  ('superadmin', 'mention.everyone'),
  ('superadmin', 'poll.create'),
  ('superadmin', 'race.manage'),
  ('superadmin', 'channel.wipe'),
  ('superadmin', 'evening.manage'),
  ('superadmin', 'season.manage'),
  ('superadmin', 'driver.registry.manage'),
  ('superadmin', 'driver.sensitive.read'),
  ('superadmin', 'driver.notes.read'),
  ('superadmin', 'invitation.manage'),
  ('superadmin', 'audit.view'),
  ('superadmin', 'stats.view'),
  ('superadmin', 'settings.platform.manage'),
  ('superadmin', 'competition.view'),
  ('superadmin', 'competition.manage'),
  ('superadmin', 'competition.payments'),
  ('superadmin', 'competition.results'),
  ('superadmin', 'role.assign.forare'),
  ('superadmin', 'role.assign.kvallslista'),
  ('superadmin', 'role.assign.sasongslista'),
  ('superadmin', 'role.assign.moderator'),
  ('superadmin', 'role.assign.administrator'),
  ('superadmin', 'role.assign.superadmin'),
  ('superadmin', 'settings.security.manage'),
  ('superadmin', 'settings.system.manage')
) AS v(role_key, perm_key) JOIN roles r ON r.key = v.role_key JOIN permissions p ON p.key = v.perm_key;

INSERT INTO channel_categories (name, sort_order) VALUES
  ('ALLMÄNT', 1),
  ('INTERNT', 2),
  ('ADMIN', 3);

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Fordonsfrågor', 'Allmänna frågor om fordon – öppen för alla.', 1 FROM channel_categories WHERE name = 'ALLMÄNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('bas', true, true, true, false),
  ('moderator', true, true, true, true),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Bilbyggen', 'Visa upp och diskutera projekt.', 2 FROM channel_categories WHERE name = 'ALLMÄNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('bas', true, true, true, false),
  ('moderator', true, true, true, true),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Bilvård och styling', 'Rekond, folie, fälgar och utseende.', 3 FROM channel_categories WHERE name = 'ALLMÄNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('bas', true, true, true, false),
  ('moderator', true, true, true, true),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Biljud och elektronik', 'Ljudsystem, belysning och elektronik.', 4 FROM channel_categories WHERE name = 'ALLMÄNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('bas', true, true, true, false),
  ('moderator', true, true, true, true),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Teknik och felsökning', 'Hjälp med fel och tekniska problem.', 5 FROM channel_categories WHERE name = 'ALLMÄNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('bas', true, true, true, false),
  ('moderator', true, true, true, true),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Köp och sälj', 'Annonser för delar och fordon.', 6 FROM channel_categories WHERE name = 'ALLMÄNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('bas', true, true, true, false),
  ('moderator', true, true, true, true),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Förarlista', 'Förarlistan. Endast administratörer skriver.', 1 FROM channel_categories WHERE name = 'INTERNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('forare', true, true, false, false),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Intern information', 'Information till förare. Endast administratörer skriver.', 2 FROM channel_categories WHERE name = 'INTERNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('forare', true, true, false, false),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Kvällslista', 'Kvällslistan. Endast administratörer skriver.', 3 FROM channel_categories WHERE name = 'INTERNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('kvallslista', true, true, false, false),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Säsongslista', 'Säsongslistan. Endast administratörer skriver.', 4 FROM channel_categories WHERE name = 'INTERNT' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('sasongslista', true, true, false, false),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Administratörschatt', 'Endast administratörer.', 1 FROM channel_categories WHERE name = 'ADMIN' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

WITH ch AS (INSERT INTO channels (kind, category_id, name, description, sort_order)
  SELECT 'kanal', id, 'Moderatorchatt', 'Moderatorer och administratörer.', 2 FROM channel_categories WHERE name = 'ADMIN' RETURNING id)
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, v.cv, v.cr, v.cw, v.cm FROM ch, (VALUES
  ('moderator', true, true, true, false),
  ('administrator', true, true, true, true),
  ('superadmin', true, true, true, true)
) AS v(role_key, cv, cr, cw, cm) JOIN roles r ON r.key = v.role_key;

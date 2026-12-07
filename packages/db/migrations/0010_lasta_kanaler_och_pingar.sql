-- Förarchatt, Kvällsplanering och Säsongsinformation: bara administratörer skriver.
-- Förare, kvällslistan och säsongslistan läser. Namnen ändras inte.
UPDATE channel_role_access a SET can_write = false, can_moderate = false
FROM channels c, roles r
WHERE a.channel_id = c.id AND a.role_id = r.id AND c.kind = 'kanal'
  AND (c.name, r.key) IN (('Förarchatt', 'forare'), ('Kvällsplanering', 'kvallslista'), ('Säsongsinformation', 'sasongslista'));

-- Pinga roller och @alla: bara administratörer.
INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('mention.everyone', 'Pinga roller och @alla', 'admin', 100, true)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.key IN ('administrator', 'superadmin') AND p.key = 'mention.everyone'
ON CONFLICT DO NOTHING;

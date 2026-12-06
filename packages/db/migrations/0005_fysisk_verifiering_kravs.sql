-- Ingenting syns förrän personen är fysiskt verifierad av en administratör.
-- Tills dess har kontot inga kanaler, inga samtal och inga behörigheter som kräver verifiering.
-- Reglerna ligger i databasen, så att varken API:t eller klienten kan gå runt dem.

-- Grundbehörigheterna kräver nu verifiering (de ges fortfarande av BAS-rollen).
UPDATE permissions SET requires_verification = true
WHERE key IN ('profile.edit_own', 'dm.send', 'group.create_private');

CREATE FUNCTION user_is_verified(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM users u JOIN user_verifications v ON v.user_id = u.id
    WHERE u.id = p_user AND u.status = 'aktiv' AND v.status = 'verifierad'
  )
$$;
GRANT EXECUTE ON FUNCTION user_is_verified(uuid) TO trestad_app;

-- Behörigheter som kräver verifiering gäller bara verifierade personer – även när de kommer från en roll.
CREATE OR REPLACE FUNCTION effective_permissions(p_user uuid) RETURNS TABLE (key text)
LANGUAGE sql STABLE AS $$
  WITH verified AS (SELECT user_is_verified(p_user) AS ok),
  active AS (SELECT 1 FROM users WHERE id = p_user AND status = 'aktiv'),
  allowed AS (
    SELECT p.key FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id, verified
    WHERE rp.role_id IN (SELECT role_id FROM effective_roles(p_user))
      AND (NOT p.requires_verification OR verified.ok)
    UNION
    SELECT p.key FROM user_permission_overrides o
    JOIN permissions p ON p.id = o.permission_id, verified
    WHERE o.user_id = p_user AND o.revoked_at IS NULL AND o.effect = 'allow'
      AND (NOT p.requires_verification OR verified.ok)
      AND EXISTS (SELECT 1 FROM active)
  ),
  denied AS (
    SELECT p.key FROM user_permission_overrides o
    JOIN permissions p ON p.id = o.permission_id
    WHERE o.user_id = p_user AND o.revoked_at IS NULL AND o.effect = 'deny'
  )
  SELECT key FROM allowed EXCEPT SELECT key FROM denied
$$;

-- Kanaler: bara för verifierade. Gäller även individuella undantag (allow).
CREATE OR REPLACE FUNCTION user_channel_access(p_user uuid)
RETURNS TABLE (channel_id uuid, can_view boolean, can_read boolean, can_write boolean, can_moderate boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT 1 WHERE user_is_verified(p_user)),
  er AS (SELECT role_id FROM effective_roles(p_user)),
  role_acc AS (
    SELECT a.channel_id, bool_or(a.can_view) v, bool_or(a.can_read) r, bool_or(a.can_write) w, bool_or(a.can_moderate) m
    FROM channel_role_access a WHERE a.role_id IN (SELECT role_id FROM er) GROUP BY a.channel_id
  )
  SELECT c.id,
         true,
         coalesce(ua.can_read, ra.r, false),
         coalesce(ua.can_write, ra.w, false) AND coalesce(ua.can_read, ra.r, false) AND NOT c.is_locked,
         coalesce(ra.m, false) AND coalesce(ua.can_read, ra.r, false)
  FROM channels c
  CROSS JOIN active
  LEFT JOIN role_acc ra ON ra.channel_id = c.id
  LEFT JOIN channel_user_access ua ON ua.channel_id = c.id AND ua.user_id = p_user
  WHERE c.kind = 'kanal' AND NOT c.is_archived
    AND coalesce(ua.effect, '') <> 'deny'
    AND (ua.effect = 'allow' OR coalesce(ra.v, false))
$$;

-- Samtal: en person som inte (längre) är verifierad är inte med i några samtal.
CREATE OR REPLACE FUNCTION user_conversations(p_user uuid)
RETURNS TABLE (channel_id uuid, is_owner boolean)
LANGUAGE sql STABLE AS $$
  SELECT m.channel_id, m.is_owner
  FROM conversation_members m
  JOIN channels c ON c.id = m.channel_id AND c.kind IN ('dm', 'privat_grupp') AND NOT c.is_archived
  WHERE m.user_id = p_user AND m.left_at IS NULL AND user_is_verified(p_user)
$$;

-- Bara verifierade personer kan läggas till i samtal.
CREATE OR REPLACE FUNCTION conversation_member_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind text;
  v_count integer;
BEGIN
  SELECT kind INTO v_kind FROM channels WHERE id = NEW.channel_id;
  IF v_kind NOT IN ('dm', 'privat_grupp') THEN
    RAISE EXCEPTION 'Medlemmar kan bara läggas till i direktmeddelanden och gruppchattar' USING ERRCODE = '23514';
  END IF;
  IF NEW.left_at IS NULL AND NOT user_is_verified(NEW.user_id) THEN
    RAISE EXCEPTION 'Kontot är inte aktivt och fysiskt verifierat' USING ERRCODE = '23514';
  END IF;
  IF v_kind = 'dm' THEN
    SELECT count(*) INTO v_count FROM conversation_members WHERE channel_id = NEW.channel_id AND user_id <> NEW.user_id;
    IF v_count >= 2 THEN
      RAISE EXCEPTION 'Ett direktmeddelande har bara två deltagare' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 1. Förarregistret tas bort. Tävlingarna har egna uppgifter om bilen, så registret behövs inte.
--    Revisionsloggen om registret finns kvar, eftersom loggar aldrig tas bort.
-- 2. Varje tävling får en egen infokanal. Den kan läsas av:
--      * förare som har betalat sin plats,
--      * alla med rollen FÖRARE, om en administratör kryssar i det,
--      * publiken (KVÄLLSLISTA och SÄSONGSLISTA), om en administratör kryssar i det.
--    Bara administratörer skriver. Moderatorer har ingen åtkomst: de sköter de allmänna kanalerna.
--    Reglerna ligger här i databasen, så att kanallistan och chattrummen alltid stämmer med tävlingen.

-- ─────────── Förarregistret bort ───────────
DROP TABLE driver_notes;
DROP TABLE driver_profiles;
DROP FUNCTION driver_note_rules();
DROP FUNCTION driver_profile_rules();

DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key LIKE 'driver.%');
DELETE FROM user_permission_overrides WHERE permission_id IN (SELECT id FROM permissions WHERE key LIKE 'driver.%');
DELETE FROM permissions WHERE key LIKE 'driver.%';

-- ─────────── Tävlingskanaler ───────────
ALTER TABLE competitions
  ADD COLUMN info_to_drivers boolean NOT NULL DEFAULT false,
  ADD COLUMN info_to_public  boolean NOT NULL DEFAULT false;

ALTER TABLE channels ADD COLUMN competition_id uuid UNIQUE REFERENCES competitions(id);

UPDATE channel_categories SET sort_order = sort_order + 1 WHERE sort_order >= 2;
INSERT INTO channel_categories (name, sort_order) VALUES ('TÄVLINGAR', 2);

-- Kanalens rollåtkomst räknas alltid fram ur tävlingen.
CREATE FUNCTION competition_channel_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_channel uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO channels (kind, category_id, name, description, competition_id, created_by)
    SELECT 'kanal', id, NEW.name, 'Information om tävlingen. Endast administratörer skriver.', NEW.id, NEW.created_by
    FROM channel_categories WHERE name = 'TÄVLINGAR'
    RETURNING id INTO v_channel;
  ELSE
    UPDATE channels SET name = NEW.name WHERE competition_id = NEW.id AND name <> NEW.name;
    SELECT id INTO v_channel FROM channels WHERE competition_id = NEW.id;
    IF NEW.info_to_drivers = OLD.info_to_drivers AND NEW.info_to_public = OLD.info_to_public THEN
      RETURN NEW;
    END IF;
  END IF;

  DELETE FROM channel_role_access WHERE channel_id = v_channel;
  INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
  SELECT v_channel, r.id, true, true, r.key IN ('administrator', 'superadmin'), r.key IN ('administrator', 'superadmin')
  FROM roles r
  WHERE r.key IN ('administrator', 'superadmin')
     OR (NEW.info_to_drivers AND r.key = 'forare')
     OR (NEW.info_to_public AND r.key IN ('kvallslista', 'sasongslista'));
  RETURN NEW;
END $$;
CREATE TRIGGER competition_channel_sync AFTER INSERT OR UPDATE ON competitions
  FOR EACH ROW EXECUTE FUNCTION competition_channel_sync();

-- Kanalen hör till tävlingen för alltid.
CREATE FUNCTION channel_competition_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.competition_id IS DISTINCT FROM OLD.competition_id THEN
    RAISE EXCEPTION 'Kanalens tävling kan inte ändras' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channel_competition_immutable BEFORE UPDATE OF competition_id ON channels
  FOR EACH ROW EXECUTE FUNCTION channel_competition_immutable();

-- Tävlingar som redan finns får sin kanal nu.
INSERT INTO channels (kind, category_id, name, description, competition_id, created_by)
SELECT 'kanal', cc.id, c.name, 'Information om tävlingen. Endast administratörer skriver.', c.id, c.created_by
FROM competitions c CROSS JOIN channel_categories cc WHERE cc.name = 'TÄVLINGAR';
INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
SELECT ch.id, r.id, true, true, true, true
FROM channels ch CROSS JOIN roles r WHERE ch.competition_id IS NOT NULL AND r.key IN ('administrator', 'superadmin');

-- Som förut, plus: den som har betalat sin plats i en tävling kan läsa tävlingens kanal.
CREATE OR REPLACE FUNCTION user_channel_access(p_user uuid)
RETURNS TABLE (channel_id uuid, can_view boolean, can_read boolean, can_write boolean, can_moderate boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT 1 WHERE user_is_verified(p_user)),
  er AS (SELECT role_id FROM effective_roles(p_user)),
  role_acc AS (
    SELECT x.channel_id, bool_or(x.v) v, bool_or(x.r) r, bool_or(x.w) w, bool_or(x.m) m FROM (
      SELECT a.channel_id, a.can_view v, a.can_read r, a.can_write w, a.can_moderate m
      FROM channel_role_access a WHERE a.role_id IN (SELECT role_id FROM er)
      UNION ALL
      SELECT ch.id, true, true, false, false
      FROM channels ch JOIN competition_entries e ON e.competition_id = ch.competition_id
      WHERE e.user_id = p_user AND e.status = 'betald'
    ) x GROUP BY x.channel_id
  ),
  staff AS (SELECT user_is_staff(p_user) AS ok)
  SELECT c.id,
         true,
         coalesce(ua.can_read, ra.r, false),
         coalesce(ua.can_write, ra.w, false) AND coalesce(ua.can_read, ra.r, false) AND NOT c.is_locked,
         coalesce(ra.m, false) AND coalesce(ua.can_read, ra.r, false)
  FROM channels c
  CROSS JOIN active
  CROSS JOIN staff
  LEFT JOIN role_acc ra ON ra.channel_id = c.id
  LEFT JOIN channel_user_access ua ON ua.channel_id = c.id AND ua.user_id = p_user
  WHERE c.kind = 'kanal' AND NOT c.is_archived
    AND (c.closed_at IS NULL OR staff.ok)
    AND coalesce(ua.effect, '') <> 'deny'
    AND (ua.effect = 'allow' OR coalesce(ra.v, false))
$$;

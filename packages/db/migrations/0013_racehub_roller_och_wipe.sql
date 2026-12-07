-- Race hub, tidsbegränsade roller och wipe.
--
-- Förarlista, Kvällslista och Säsongslista är utskickslistor för var racet äger rum.
--  * Race hub: administratörer lägger in förvalda platser (namn, Google Maps-länk och adress).
--    Ett klick släpper platsen till förarna direkt och till publiken direkt eller efter en fördröjning.
--  * KVÄLLSLISTA köps för en kväll. Rollen tas bort automatiskt 24 timmar efter att den gavs.
--  * SÄSONGSLISTA gäller tills en administratör tar bort den.
--  * Wipe: om någon obehörig har tagit sig in i en kanal kan superadmin ta bort rollerna som
--    ger åtkomst till kanalen från alla, eller stänga kanalen om den är öppen för alla verifierade.
--
-- Platserna lagras krypterade med fältnyckeln (i vila). Databasen ser bara chiffertext.

-- ─────────── Vilken kanal som är vilken lista ───────────
ALTER TABLE channels ADD COLUMN info_list text CHECK (info_list IN ('forare', 'kvall', 'sasong'));
CREATE UNIQUE INDEX channels_info_list ON channels (info_list) WHERE info_list IS NOT NULL;
UPDATE channels SET info_list = 'forare' WHERE kind = 'kanal' AND name = 'Förarlista';
UPDATE channels SET info_list = 'kvall' WHERE kind = 'kanal' AND name = 'Kvällslista';
UPDATE channels SET info_list = 'sasong' WHERE kind = 'kanal' AND name = 'Säsongslista';

-- ─────────── Behörigheter ───────────
INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('race.manage', 'Släppa platser i race hubben', 'admin', 100, true),
  ('channel.wipe', 'Wipea en kanal (bara superadmin)', 'admin', 100, true)
ON CONFLICT (key) DO NOTHING;
-- Race hubben sköts av administratörer. Wipe kan bara superadmin göra.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE (r.key IN ('administrator', 'superadmin') AND p.key = 'race.manage') OR (r.key = 'superadmin' AND p.key = 'channel.wipe')
ON CONFLICT DO NOTHING;
DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id AND p.key = 'channel.wipe' AND r.key <> 'superadmin';

-- KVÄLLSLISTA och SÄSONGSLISTA ger bara sin infokanal, inte sidorna för kvällar och säsonger.
DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND ((r.key = 'kvallslista' AND p.key = 'evening.view') OR (r.key = 'sasongslista' AND p.key = 'season.view'));

-- Bara administratörer skapar grupper och kanaler. Befintliga grupper finns kvar.
DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND ((r.key = 'bas' AND p.key = 'group.create_private') OR (r.key = 'moderator' AND p.key = 'group.create_public'));
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.key IN ('administrator', 'superadmin') AND p.key IN ('group.create_private', 'group.create_public')
ON CONFLICT DO NOTHING;

-- ─────────── Tidsbegränsade roller ───────────
ALTER TABLE user_roles ADD COLUMN expires_at timestamptz;
ALTER TABLE user_roles DROP CONSTRAINT aterkallning_komplett;
ALTER TABLE user_roles ADD CONSTRAINT aterkallning_komplett CHECK (
  (revoked_at IS NULL) = (revoked_by IS NULL)
  OR (revoked_at IS NOT NULL AND revoked_by IS NULL AND revoke_reason IN ('konto_raderat', 'utgangen'))
);
CREATE INDEX user_roles_expiring ON user_roles (expires_at) WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

-- En utgången roll gäller inte längre, även om jobbet som återkallar den inte har hunnit köra.
CREATE OR REPLACE FUNCTION effective_roles(p_user uuid) RETURNS TABLE (role_id integer, key text, rank integer)
LANGUAGE sql STABLE AS $$
  SELECT r.id, r.key, r.rank
  FROM user_roles ur
  JOIN roles r ON r.id = ur.role_id
  JOIN users u ON u.id = ur.user_id AND u.status = 'aktiv'
  LEFT JOIN user_verifications v ON v.user_id = ur.user_id
  WHERE ur.user_id = p_user
    AND ur.revoked_at IS NULL
    AND (ur.expires_at IS NULL OR ur.expires_at > now())
    AND (NOT r.requires_verification OR v.status = 'verifierad')
$$;

CREATE OR REPLACE FUNCTION trg_user_roles_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r roles%ROWTYPE; v_status text; u_status text;
BEGIN
  SELECT * INTO r FROM roles WHERE id = NEW.role_id;
  SELECT status INTO u_status FROM users WHERE id = NEW.user_id;
  IF u_status <> 'aktiv' THEN
    RAISE EXCEPTION 'Roller kan bara tilldelas aktiva konton' USING ERRCODE = 'check_violation';
  END IF;

  -- KVÄLLSLISTA gäller alltid exakt 24 timmar. Inga andra roller har slutdatum.
  -- Databasen sätter tiden själv, så att ingen kan ge en längre kvällsbiljett.
  NEW.granted_at := now();
  NEW.expires_at := CASE WHEN r.key = 'kvallslista' THEN now() + interval '24 hours' END;

  IF NEW.granted_by IS NULL THEN
    IF r.key = 'bas' THEN
      NULL;
    ELSIF r.key = 'superadmin' AND NOT EXISTS (
      SELECT 1 FROM user_roles ur JOIN roles x ON x.id = ur.role_id
      WHERE x.key = 'superadmin' AND ur.revoked_at IS NULL) THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'Rollen % måste tilldelas av en administratör', r.key USING ERRCODE = 'check_violation';
    END IF;
  ELSIF r.key = 'bas' THEN
    RAISE EXCEPTION 'BAS tilldelas bara automatiskt vid registrering' USING ERRCODE = 'check_violation';
  ELSE
    IF NOT EXISTS (SELECT 1 FROM effective_permissions(NEW.granted_by) p WHERE p.key = r.assign_permission) THEN
      RAISE EXCEPTION 'Tilldelaren saknar behörigheten %', r.assign_permission USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT can_manage(NEW.granted_by, NEW.user_id) THEN
      RAISE EXCEPTION 'Tilldelaren får inte hantera denna användare' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF r.requires_verification THEN
    SELECT status INTO v_status FROM user_verifications WHERE user_id = NEW.user_id;
    IF v_status IS DISTINCT FROM 'verifierad' THEN
      RAISE EXCEPTION 'Rollen % kräver att personen är verifierad (nuvarande status: %)', r.key, coalesce(v_status, 'saknas')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION trg_user_roles_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.role_id <> OLD.role_id OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
     OR NEW.granted_at <> OLD.granted_at OR NEW.note IS DISTINCT FROM OLD.note OR NEW.id <> OLD.id
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'En rolltilldelning kan inte ändras, bara återkallas' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Rolltilldelningen är redan återkallad' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT key FROM roles WHERE id = OLD.role_id) = 'bas'
     AND NEW.revoked_at IS NOT NULL
     AND (SELECT status FROM users WHERE id = OLD.user_id) <> 'raderad' THEN
    RAISE EXCEPTION 'BAS-rollen kan inte tas bort från ett konto som finns kvar' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.revoked_by IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM effective_permissions(NEW.revoked_by) p
                   WHERE p.key = (SELECT assign_permission FROM roles WHERE id = OLD.role_id))
       OR NOT can_manage(NEW.revoked_by, OLD.user_id) THEN
      RAISE EXCEPTION 'Den som återkallar saknar behörighet för rollen eller användaren' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL AND NEW.revoke_reason = 'utgangen' THEN
    -- Systemet tar bort en roll vars tid har gått ut, och bara då.
    IF OLD.expires_at IS NULL OR OLD.expires_at > now() THEN
      RAISE EXCEPTION 'Rollen har inte gått ut' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL AND (SELECT status FROM users WHERE id = OLD.user_id) <> 'raderad' THEN
    RAISE EXCEPTION 'Återkallning utan administratör är bara tillåten för raderade konton' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

-- Tar bort roller vars tid har gått ut. Körs regelbundet av API:t och innan en roll tilldelas.
-- Varje borttagning loggas av revisionstriggern med orsaken "utgangen".
CREATE FUNCTION expire_roles() RETURNS TABLE (user_id uuid, role text) LANGUAGE sql AS $$
  UPDATE user_roles ur SET revoked_at = now(), revoke_reason = 'utgangen'
  FROM roles r
  WHERE r.id = ur.role_id AND ur.revoked_at IS NULL AND ur.expires_at IS NOT NULL AND ur.expires_at <= now()
  RETURNING ur.user_id, r.key
$$;

-- ─────────── Stängda kanaler (efter wipe) ───────────
ALTER TABLE channels ADD COLUMN closed_at timestamptz;
ALTER TABLE channels ADD COLUMN closed_by uuid REFERENCES users(id);
ALTER TABLE channels ADD CONSTRAINT channels_closed CHECK ((closed_at IS NULL) = (closed_by IS NULL));

CREATE FUNCTION user_is_staff(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM effective_roles(p_user) WHERE key IN ('administrator', 'superadmin'))
$$;

-- Som förut, men en stängd kanal syns bara för administratörer.
CREATE OR REPLACE FUNCTION user_channel_access(p_user uuid)
RETURNS TABLE (channel_id uuid, can_view boolean, can_read boolean, can_write boolean, can_moderate boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT 1 WHERE user_is_verified(p_user)),
  er AS (SELECT role_id FROM effective_roles(p_user)),
  role_acc AS (
    SELECT a.channel_id, bool_or(a.can_view) v, bool_or(a.can_read) r, bool_or(a.can_write) w, bool_or(a.can_moderate) m
    FROM channel_role_access a WHERE a.role_id IN (SELECT role_id FROM er) GROUP BY a.channel_id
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

-- ─────────── Race hub: förvalda platser ───────────
CREATE TABLE race_locations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name_enc     bytea NOT NULL,
  maps_url_enc bytea NOT NULL,
  address_enc  bytea NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid NOT NULL REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz
);

-- ─────────── Race hub: utskick ───────────
-- Ett utskick är en kopia av platsen när den släpptes, så att en senare ändring av platsen
-- inte ändrar vad som redan har gått ut.
CREATE TABLE race_releases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id  uuid NOT NULL REFERENCES race_locations(id),
  name_enc     bytea NOT NULL,
  maps_url_enc bytea NOT NULL,
  address_enc  bytea NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  public_at    timestamptz NOT NULL,  -- när publiken (Kvällslista, Säsongslista) får se den
  notified_at  timestamptz,           -- när publiken fick en liveuppdatering
  CHECK (public_at >= created_at AND public_at <= created_at + interval '4 hours')
);
CREATE INDEX race_releases_created ON race_releases (created_at DESC);
CREATE INDEX race_releases_pending ON race_releases (public_at) WHERE notified_at IS NULL;

CREATE FUNCTION race_location_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_actor uuid := list_actor();
BEGIN
  IF NOT user_has_permission(v_actor, 'race.manage') THEN
    RAISE EXCEPTION 'Bara administratörer hanterar race hubben' USING ERRCODE = '23514';
  END IF;
  IF NEW.updated_by <> v_actor OR (TG_OP = 'INSERT' AND NEW.created_by <> v_actor) THEN
    RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at) THEN
    RAISE EXCEPTION 'Platsens ursprung kan inte ändras' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER race_location_rules BEFORE INSERT OR UPDATE ON race_locations FOR EACH ROW EXECUTE FUNCTION race_location_rules();
CREATE TRIGGER race_locations_ingen_delete BEFORE DELETE ON race_locations FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

CREATE FUNCTION race_release_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_actor uuid;
BEGIN
  -- Systemet markerar att publiken har fått en liveuppdatering. Inget annat får ändras då.
  IF TG_OP = 'UPDATE' AND NEW.notified_at IS DISTINCT FROM OLD.notified_at
     AND (NEW.location_id, NEW.name_enc, NEW.maps_url_enc, NEW.address_enc, NEW.created_by, NEW.created_at, NEW.public_at)
       = (OLD.location_id, OLD.name_enc, OLD.maps_url_enc, OLD.address_enc, OLD.created_by, OLD.created_at, OLD.public_at) THEN
    RETURN NEW;
  END IF;
  v_actor := list_actor();
  IF NOT user_has_permission(v_actor, 'race.manage') THEN
    RAISE EXCEPTION 'Bara administratörer släpper platser' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_by <> v_actor THEN RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501'; END IF;
    NEW.created_at := now();
    NEW.notified_at := NULL;
    RETURN NEW;
  END IF;
  -- Efteråt kan bara tiden för publiken flyttas tidigare (släpp nu).
  IF (NEW.location_id, NEW.name_enc, NEW.maps_url_enc, NEW.address_enc, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.location_id, OLD.name_enc, OLD.maps_url_enc, OLD.address_enc, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Ett utskick kan inte ändras. Släpp ett nytt.' USING ERRCODE = '23514';
  END IF;
  IF NEW.public_at > OLD.public_at THEN
    RAISE EXCEPTION 'Ett utskick som redan är utlovat till publiken kan inte skjutas upp' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER race_release_rules BEFORE INSERT OR UPDATE ON race_releases FOR EACH ROW EXECUTE FUNCTION race_release_rules();
CREATE TRIGGER race_releases_ingen_delete BEFORE DELETE ON race_releases FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

GRANT SELECT, INSERT, UPDATE ON race_locations, race_releases TO trestad_app;
GRANT EXECUTE ON FUNCTION expire_roles(), user_is_staff(uuid) TO trestad_app;

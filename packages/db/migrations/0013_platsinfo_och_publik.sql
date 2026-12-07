-- Platsinfo och publik.
--
-- Förarlista, Kvällslista och Säsongslista är utskickslistor för var racet äger rum.
--  * Admin skriver platsinfon för en kväll en gång. Förarna får den direkt, publiken efter en
--    fördröjning (eller när admin släpper den tidigare).
--  * Kvällens publik har köpt just den kvällen och får bara info om den. 24 timmar efter kvällens
--    start rensas alla som fick tillgång via kvällen bort, och de lämnar kanalen Kvällslista.
--  * Säsongslistan är publik som köpt hela säsongen och får info om alla kvällar under säsongen.
--  * Ingen lägger till sig själv. Admin lägger till efter betalning.
--
-- Platsinfon lagras krypterad med fältnyckeln (i vila) och lämnas bara ut av API:t till den som
-- har rätt till den, vid rätt tidpunkt.

-- ─────────── Vilken kanal som är vilken lista ───────────
ALTER TABLE channels ADD COLUMN info_list text CHECK (info_list IN ('forare', 'kvall', 'sasong'));
CREATE UNIQUE INDEX channels_info_list ON channels (info_list) WHERE info_list IS NOT NULL;
UPDATE channels SET info_list = 'forare' WHERE kind = 'kanal' AND name = 'Förarlista';
UPDATE channels SET info_list = 'kvall' WHERE kind = 'kanal' AND name = 'Kvällslista';
UPDATE channels SET info_list = 'sasong' WHERE kind = 'kanal' AND name = 'Säsongslista';

-- ─────────── Kvällar: starttid och rensning ───────────
ALTER TABLE evenings ADD COLUMN starts_at time NOT NULL DEFAULT '20:00';
ALTER TABLE evenings ADD COLUMN audience_cleared_at timestamptz;

CREATE FUNCTION evening_clears_at(p_date date, p_time time) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
  SELECT ((p_date + p_time) AT TIME ZONE 'Europe/Stockholm') + interval '24 hours'
$$;

-- Publiken heter publik (förut "deltagare").
ALTER TABLE evening_participants DROP CONSTRAINT evening_participants_part_check;
-- Bara namnbyte på befintliga rader; regeln om avsändare gäller ändringar som görs via API:t.
ALTER TABLE evening_participants DISABLE TRIGGER evening_participant_rules;
UPDATE evening_participants SET part = 'publik' WHERE part = 'deltagare';
ALTER TABLE evening_participants ENABLE TRIGGER evening_participant_rules;
ALTER TABLE evening_participants ADD CONSTRAINT evening_participants_part_check CHECK (part IN ('forare', 'publik'));

-- Deltagarregler, nu med rensningen: när kvällens tid har gått ut tas publiken bort av systemet.
-- Rensningen kan bara ta bort publik från en kväll vars tid har gått ut – inget annat.
CREATE OR REPLACE FUNCTION list_participant_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid;
  v_perm text := CASE TG_TABLE_NAME WHEN 'evening_participants' THEN 'evening.manage' ELSE 'season.manage' END;
  v_user uuid := CASE TG_OP WHEN 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
BEGIN
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'evening_participants' AND current_setting('tm.system', true) = 'rensning' THEN
    IF OLD.part = 'publik' AND EXISTS (SELECT 1 FROM evenings e WHERE e.id = OLD.evening_id AND evening_clears_at(e.date, e.starts_at) <= now()) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Rensningen gäller bara publik efter kvällen' USING ERRCODE = '23514';
  END IF;
  v_actor := list_actor();
  IF v_user = v_actor THEN
    RAISE EXCEPTION 'Du kan inte lägga till, ändra eller ta bort dig själv på en lista' USING ERRCODE = '23514';
  END IF;
  IF NOT user_has_permission(v_actor, v_perm) THEN
    RAISE EXCEPTION 'Bara administratörer hanterar listan' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.updated_by <> v_actor OR (TG_OP = 'INSERT' AND NEW.added_by <> v_actor) THEN
    RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.user_id <> OLD.user_id OR NEW.added_by <> OLD.added_by OR NEW.added_at <> OLD.added_at) THEN
    RAISE EXCEPTION 'Deltagaren kan inte bytas ut' USING ERRCODE = '23514';
  END IF;
  IF NOT user_is_verified(NEW.user_id) THEN
    RAISE EXCEPTION 'Personen är inte aktiv och fysiskt verifierad' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'evening_participants' THEN
    IF NEW.part = 'forare' AND NOT user_has_role(NEW.user_id, 'forare') THEN
      RAISE EXCEPTION 'Personen har inte rollen FÖRARE' USING ERRCODE = '23514';
    END IF;
    IF NEW.part = 'publik' AND EXISTS (SELECT 1 FROM evenings e WHERE e.id = NEW.evening_id AND evening_clears_at(e.date, e.starts_at) <= now()) THEN
      RAISE EXCEPTION 'Kvällen är över och publiken har rensats' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- Rensar publiken från kvällar vars tid har gått ut. Körs regelbundet av API:t.
-- Returnerar vilka som togs bort, så att deras tillgång till kanalen kan dras tillbaka direkt.
CREATE FUNCTION clear_evening_audiences() RETURNS TABLE (evening_id uuid, user_id uuid) LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('tm.system', 'rensning', true);
  RETURN QUERY
    DELETE FROM evening_participants ep
    USING evenings e
    WHERE e.id = ep.evening_id AND ep.part = 'publik' AND evening_clears_at(e.date, e.starts_at) <= now()
    RETURNING ep.evening_id, ep.user_id;
  PERFORM set_config('tm.system', '', true);
END $$;

-- ─────────── Vem som är publik just nu ───────────
CREATE FUNCTION user_on_evening_audience(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM evening_participants ep JOIN evenings e ON e.id = ep.evening_id
                 WHERE ep.user_id = p_user AND ep.part = 'publik' AND e.status <> 'installd'
                   AND evening_clears_at(e.date, e.starts_at) > now())
$$;
CREATE FUNCTION user_on_season_audience(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM season_participants sp JOIN seasons s ON s.id = sp.season_id
                 WHERE sp.user_id = p_user AND sp.status = 'aktiv' AND s.status <> 'avslutad')
$$;

-- Kanalåtkomst: som förut, plus läsrätt i Kvällslista för kvällens publik och i Säsongslista för säsongens.
CREATE OR REPLACE FUNCTION user_channel_access(p_user uuid)
RETURNS TABLE (channel_id uuid, can_view boolean, can_read boolean, can_write boolean, can_moderate boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT 1 WHERE user_is_verified(p_user)),
  er AS (SELECT role_id FROM effective_roles(p_user)),
  role_acc AS (
    SELECT a.channel_id, bool_or(a.can_view) v, bool_or(a.can_read) r, bool_or(a.can_write) w, bool_or(a.can_moderate) m
    FROM channel_role_access a WHERE a.role_id IN (SELECT role_id FROM er) GROUP BY a.channel_id
  ),
  audience AS (
    SELECT c.id AS channel_id FROM channels c
    WHERE (c.info_list = 'kvall' AND user_on_evening_audience(p_user))
       OR (c.info_list = 'sasong' AND user_on_season_audience(p_user))
  )
  SELECT c.id,
         true,
         coalesce(ua.can_read, ra.r OR au.channel_id IS NOT NULL, au.channel_id IS NOT NULL, false),
         coalesce(ua.can_write, ra.w, false) AND coalesce(ua.can_read, ra.r OR au.channel_id IS NOT NULL, au.channel_id IS NOT NULL, false) AND NOT c.is_locked,
         coalesce(ra.m, false) AND coalesce(ua.can_read, ra.r OR au.channel_id IS NOT NULL, au.channel_id IS NOT NULL, false)
  FROM channels c
  CROSS JOIN active
  LEFT JOIN role_acc ra ON ra.channel_id = c.id
  LEFT JOIN audience au ON au.channel_id = c.id
  LEFT JOIN channel_user_access ua ON ua.channel_id = c.id AND ua.user_id = p_user
  WHERE c.kind = 'kanal' AND NOT c.is_archived
    AND coalesce(ua.effect, '') <> 'deny'
    AND (ua.effect = 'allow' OR coalesce(ra.v, false) OR au.channel_id IS NOT NULL)
$$;

-- ─────────── Platsinfo ───────────
CREATE TABLE evening_announcements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evening_id  uuid NOT NULL REFERENCES evenings(id),
  body_enc    bytea NOT NULL,        -- krypterad i vila
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  public_at   timestamptz NOT NULL,  -- när publiken får se den
  notified_at timestamptz,           -- när publiken fick en liveuppdatering
  CHECK (public_at >= created_at - interval '1 minute' AND public_at <= created_at + interval '7 days')
);
CREATE INDEX evening_announcements_evening ON evening_announcements (evening_id, created_at);
CREATE INDEX evening_announcements_pending ON evening_announcements (public_at) WHERE notified_at IS NULL;

CREATE FUNCTION announcement_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_actor uuid;
BEGIN
  -- Systemet markerar att publiken har fått en liveuppdatering. Inget annat får ändras då.
  IF TG_OP = 'UPDATE' AND NEW.notified_at IS DISTINCT FROM OLD.notified_at
     AND (NEW.evening_id, NEW.body_enc, NEW.created_by, NEW.created_at, NEW.public_at) = (OLD.evening_id, OLD.body_enc, OLD.created_by, OLD.created_at, OLD.public_at) THEN
    RETURN NEW;
  END IF;
  v_actor := list_actor();
  IF NOT user_has_permission(v_actor, 'evening.manage') THEN
    RAISE EXCEPTION 'Bara administratörer skickar platsinfo' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_by <> v_actor THEN RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501'; END IF;
    RETURN NEW;
  END IF;
  -- Efteråt kan bara tidpunkten för publiken flyttas tidigare (släpp nu), och notiserna markeras.
  IF NEW.evening_id <> OLD.evening_id OR NEW.body_enc <> OLD.body_enc OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Platsinfo kan inte ändras. Skicka en ny.' USING ERRCODE = '23514';
  END IF;
  IF NEW.public_at > OLD.public_at THEN
    RAISE EXCEPTION 'Platsinfo som redan är utlovad till publiken kan inte skjutas upp' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER announcement_rules BEFORE INSERT OR UPDATE ON evening_announcements FOR EACH ROW EXECUTE FUNCTION announcement_rules();
CREATE TRIGGER evening_announcements_ingen_delete BEFORE DELETE ON evening_announcements FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

GRANT SELECT, INSERT, UPDATE ON evening_announcements TO trestad_app;
GRANT EXECUTE ON FUNCTION evening_clears_at(date, time), clear_evening_audiences(), user_on_evening_audience(uuid), user_on_season_audience(uuid) TO trestad_app;

-- Fas 4: Kvällslistan, säsongslistan och förarregistret.
--
-- Reglerna ligger i databasen, inte bara i API:t:
--  * Ingen kan lägga till sig själv, ändra sin egen post eller ta bort sig själv (CHECK och triggers).
--  * Bara den som har hanteringsbehörigheten (evening.manage, season.manage, driver.registry.manage) kan skriva.
--  * Bara aktiva, fysiskt verifierade personer kan stå på en lista. Förare på en kväll måste ha rollen FÖRARE.
--  * Känsliga fält (registreringsnummer, kontaktuppgifter, anteckningar) är krypterade i vila med
--    applikationens fältnyckel. Databasen ser bara chiffertext.
--
-- Den som gör ändringen anges av API:t med inställningen tm.actor i samma transaktion. Saknas den
-- stoppas ändringen, så att ingen ändring kan göras utan att det syns vem som gjorde den.

CREATE FUNCTION list_actor() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE v text := current_setting('tm.actor', true);
BEGIN
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION 'Ändringen saknar avsändare' USING ERRCODE = '42501';
  END IF;
  RETURN v::uuid;
END $$;

CREATE FUNCTION user_has_permission(p_user uuid, p_key text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM effective_permissions(p_user) WHERE key = p_key)
$$;

CREATE FUNCTION user_has_role(p_user uuid, p_role text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM effective_roles(p_user) er WHERE er.key = p_role)
$$;

-- ─────────── Förarregister ───────────
CREATE TABLE driver_profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id),
  vehicle        text NOT NULL CHECK (length(vehicle) BETWEEN 1 AND 60),
  vehicle_model  text NOT NULL CHECK (length(vehicle_model) BETWEEN 1 AND 60),
  reg_number_enc bytea,   -- krypterat i vila
  contact_enc    bytea,   -- krypterat i vila
  status         text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv', 'vilande', 'avstangd')),
  created_by     uuid NOT NULL REFERENCES users(id),
  updated_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ingen_sjalvregistrering CHECK (created_by <> user_id AND updated_by <> user_id)
);

CREATE TABLE driver_notes (
  id         bigserial PRIMARY KEY,
  driver_id  uuid NOT NULL REFERENCES driver_profiles(user_id),
  author_id  uuid NOT NULL REFERENCES users(id),
  body_enc   bytea NOT NULL,   -- krypterat i vila
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ingen_egen_anteckning CHECK (author_id <> driver_id)
);
CREATE INDEX driver_notes_driver ON driver_notes (driver_id, created_at DESC);

CREATE FUNCTION driver_profile_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_actor uuid := list_actor();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Förarprofiler tas inte bort. Sätt status till avstängd eller vilande.' USING ERRCODE = '23514';
  END IF;
  IF NEW.updated_by <> v_actor OR (TG_OP = 'INSERT' AND NEW.created_by <> v_actor) THEN
    RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501';
  END IF;
  IF NOT user_has_permission(v_actor, 'driver.registry.manage') THEN
    RAISE EXCEPTION 'Bara administratörer hanterar förarregistret' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.user_id <> OLD.user_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at) THEN
    RAISE EXCEPTION 'Profilens ägare kan inte ändras' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NOT user_has_role(NEW.user_id, 'forare') THEN
    RAISE EXCEPTION 'Personen har inte rollen FÖRARE' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER driver_profile_rules BEFORE INSERT OR UPDATE OR DELETE ON driver_profiles FOR EACH ROW EXECUTE FUNCTION driver_profile_rules();

CREATE FUNCTION driver_note_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.author_id <> list_actor() THEN
    RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501';
  END IF;
  IF NOT user_has_permission(NEW.author_id, 'driver.registry.manage') OR NOT user_has_permission(NEW.author_id, 'driver.notes.read') THEN
    RAISE EXCEPTION 'Bara administratörer skriver föraranteckningar' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER driver_note_rules BEFORE INSERT ON driver_notes FOR EACH ROW EXECUTE FUNCTION driver_note_rules();
-- Anteckningar är en logg: de ändras och tas aldrig bort.
CREATE TRIGGER driver_notes_las BEFORE UPDATE OR DELETE ON driver_notes FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

-- ─────────── Kvällslistan ───────────
CREATE TABLE evenings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date              date NOT NULL,
  title             text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  description       text CHECK (length(description) <= 2000),
  status            text NOT NULL DEFAULT 'planerad' CHECK (status IN ('planerad', 'bekraftad', 'genomford', 'installd')),
  internal_note_enc bytea,   -- bara för den som hanterar kvällslistan, krypterad i vila
  created_by        uuid NOT NULL REFERENCES users(id),
  updated_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX evenings_date ON evenings (date);

CREATE TABLE evening_participants (
  evening_id uuid NOT NULL REFERENCES evenings(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  part       text NOT NULL CHECK (part IN ('forare', 'deltagare')),
  status     text NOT NULL DEFAULT 'anmald_av_admin' CHECK (status IN ('anmald_av_admin', 'bekraftad', 'reserv', 'franvarande')),
  note       text CHECK (length(note) <= 300),
  added_by   uuid NOT NULL REFERENCES users(id),
  added_at   timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (evening_id, user_id),
  CONSTRAINT ingen_sjalvregistrering CHECK (added_by <> user_id AND updated_by <> user_id)
);

-- ─────────── Säsongslistan ───────────
CREATE TABLE seasons (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  description text CHECK (length(description) <= 2000),
  starts_on   date NOT NULL,
  ends_on     date NOT NULL CHECK (ends_on >= starts_on),
  status      text NOT NULL DEFAULT 'kommande' CHECK (status IN ('kommande', 'aktiv', 'avslutad')),
  created_by  uuid NOT NULL REFERENCES users(id),
  updated_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE season_participants (
  season_id  uuid NOT NULL REFERENCES seasons(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  status     text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv', 'inaktiv')),
  note       text CHECK (length(note) <= 300),
  added_by   uuid NOT NULL REFERENCES users(id),
  added_at   timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, user_id),
  CONSTRAINT ingen_sjalvregistrering CHECK (added_by <> user_id AND updated_by <> user_id)
);

-- Kvällar och säsonger: bara den med behörigheten, och avsändaren måste stämma.
CREATE FUNCTION list_item_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := list_actor();
  v_perm text := CASE TG_TABLE_NAME WHEN 'evenings' THEN 'evening.manage' ELSE 'season.manage' END;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Listan tas inte bort. Ställ in eller avsluta den i stället.' USING ERRCODE = '23514';
  END IF;
  IF NEW.updated_by <> v_actor OR (TG_OP = 'INSERT' AND NEW.created_by <> v_actor) THEN
    RAISE EXCEPTION 'Fel avsändare' USING ERRCODE = '42501';
  END IF;
  IF NOT user_has_permission(v_actor, v_perm) THEN
    RAISE EXCEPTION 'Bara administratörer hanterar listan' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at) THEN
    RAISE EXCEPTION 'Skaparen kan inte ändras' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER evening_rules BEFORE INSERT OR UPDATE OR DELETE ON evenings FOR EACH ROW EXECUTE FUNCTION list_item_rules();
CREATE TRIGGER season_rules BEFORE INSERT OR UPDATE OR DELETE ON seasons FOR EACH ROW EXECUTE FUNCTION list_item_rules();

-- Deltagare: ingen lägger till, ändrar eller tar bort sig själv.
CREATE FUNCTION list_participant_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := list_actor();
  v_perm text := CASE TG_TABLE_NAME WHEN 'evening_participants' THEN 'evening.manage' ELSE 'season.manage' END;
  v_user uuid := CASE TG_OP WHEN 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
BEGIN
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
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER evening_participant_rules BEFORE INSERT OR UPDATE OR DELETE ON evening_participants FOR EACH ROW EXECUTE FUNCTION list_participant_rules();
CREATE TRIGGER season_participant_rules BEFORE INSERT OR UPDATE OR DELETE ON season_participants FOR EACH ROW EXECUTE FUNCTION list_participant_rules();

GRANT SELECT, INSERT, UPDATE ON driver_profiles, evenings, seasons TO trestad_app;
GRANT SELECT, INSERT ON driver_notes TO trestad_app;
GRANT USAGE ON SEQUENCE driver_notes_id_seq TO trestad_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON evening_participants, season_participants TO trestad_app;
GRANT EXECUTE ON FUNCTION list_actor(), user_has_permission(uuid, text), user_has_role(uuid, text) TO trestad_app;

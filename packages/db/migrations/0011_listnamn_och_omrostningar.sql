-- ─────────── Kanalerna heter som listorna ───────────
UPDATE channels SET name = 'Förarlista', description = 'Förarlistan. Endast administratörer skriver.' WHERE kind = 'kanal' AND name = 'Förarchatt';
UPDATE channels SET name = 'Kvällslista', description = 'Kvällslistan. Endast administratörer skriver.' WHERE kind = 'kanal' AND name = 'Kvällsplanering';
UPDATE channels SET name = 'Säsongslista', description = 'Säsongslistan. Endast administratörer skriver.' WHERE kind = 'kanal' AND name = 'Säsongsinformation';

-- ─────────── Omröstningar ───────────
-- Anonyma och krypterade:
--  * Frågan och alternativen finns bara i det krypterade chattmeddelandet. Här sparas bara antalet alternativ.
--  * Rösterna är krypterade med en nyckel som bara finns i chattmeddelandet. Servern kan inte räkna dem.
--  * Varje person får en röstbiljett signerad en gång (blind signatur). Rösten skickas utan inloggning
--    med biljetten. Här finns ingenting som kopplar en röst till en person: poll_tokens säger bara att
--    personen har hämtat en biljett, poll_ballots har ingen användare och ingen tidsstämpel.
INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('poll.create', 'Skapa omröstningar', 'admin', 100, true)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.key IN ('administrator', 'superadmin') AND p.key = 'poll.create'
ON CONFLICT DO NOTHING;

CREATE TABLE polls (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id   uuid NOT NULL REFERENCES channels(id),
  created_by   uuid NOT NULL REFERENCES users(id),
  option_count integer NOT NULL CHECK (option_count BETWEEN 2 AND 10),
  closes_at    timestamptz NOT NULL,
  closed_at    timestamptz,
  key_n        text NOT NULL,   -- signeringsnyckelns publika del (base64url)
  key_e        text NOT NULL,
  private_key_enc bytea NOT NULL, -- PKCS#8 PEM, krypterad med fältnyckeln. Bara för att signera biljetter.
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (closes_at > created_at AND closes_at <= created_at + interval '31 days')
);
CREATE INDEX polls_channel ON polls (channel_id);

CREATE TABLE poll_tokens (
  poll_id   uuid NOT NULL REFERENCES polls(id),
  user_id   uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (poll_id, user_id)
);

CREATE TABLE poll_ballots (
  poll_id    uuid NOT NULL REFERENCES polls(id),
  token_hash text NOT NULL CHECK (length(token_hash) BETWEEN 40 AND 50),
  iv         text NOT NULL CHECK (length(iv) BETWEEN 10 AND 30),
  ciphertext text NOT NULL CHECK (length(ciphertext) BETWEEN 16 AND 400),
  PRIMARY KEY (poll_id, token_hash)
);

-- Vem får rösta: den som kan läsa kanalen, eller är med i gruppen/samtalet.
CREATE FUNCTION channel_readable_by(p_user uuid, p_channel uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM user_channel_access(p_user) a WHERE a.channel_id = p_channel AND a.can_read)
      OR EXISTS (SELECT 1 FROM user_conversations(p_user) m WHERE m.channel_id = p_channel)
$$;
CREATE FUNCTION channel_writable_by(p_user uuid, p_channel uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM user_channel_access(p_user) a WHERE a.channel_id = p_channel AND a.can_write)
      OR EXISTS (SELECT 1 FROM user_conversations(p_user) m WHERE m.channel_id = p_channel)
$$;

-- Bara den med behörigheten poll.create, och bara där hen kan skriva.
CREATE FUNCTION poll_create_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM effective_permissions(NEW.created_by) WHERE key = 'poll.create') THEN
    RAISE EXCEPTION 'Bara administratörer kan skapa omröstningar' USING ERRCODE = '23514';
  END IF;
  IF NOT channel_writable_by(NEW.created_by, NEW.channel_id) THEN
    RAISE EXCEPTION 'Du kan inte skriva i den här kanalen' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER poll_create_rules BEFORE INSERT ON polls FOR EACH ROW EXECUTE FUNCTION poll_create_rules();

CREATE FUNCTION poll_open(p_poll uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT closed_at IS NULL AND now() < closes_at FROM polls WHERE id = p_poll
$$;

-- Biljetter och röster bara medan omröstningen är öppen, aldrig fler röster än biljetter.
CREATE FUNCTION poll_entry_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM polls WHERE id = NEW.poll_id FOR UPDATE;
  IF NOT coalesce(poll_open(NEW.poll_id), false) THEN
    RAISE EXCEPTION 'Omröstningen är stängd' USING ERRCODE = '23514';
  END IF;
  -- (Raderna i de två tabellerna har olika fält, så varje kontroll ligger i sin egen gren.)
  IF TG_TABLE_NAME = 'poll_tokens' THEN
    IF NOT channel_readable_by(NEW.user_id, (SELECT channel_id FROM polls WHERE id = NEW.poll_id)) THEN
      RAISE EXCEPTION 'Du kan inte rösta i den här omröstningen' USING ERRCODE = '23514';
    END IF;
  ELSIF (SELECT count(*) FROM poll_ballots WHERE poll_id = NEW.poll_id) >= (SELECT count(*) FROM poll_tokens WHERE poll_id = NEW.poll_id) THEN
    RAISE EXCEPTION 'Fler röster än utdelade röstbiljetter' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER poll_tokens_rules BEFORE INSERT ON poll_tokens FOR EACH ROW EXECUTE FUNCTION poll_entry_rules();
CREATE TRIGGER poll_ballots_rules BEFORE INSERT ON poll_ballots FOR EACH ROW EXECUTE FUNCTION poll_entry_rules();
-- En röst går inte att ändra eller ta bort, och en biljett går inte att ta tillbaka.
CREATE TRIGGER poll_ballots_las BEFORE UPDATE OR DELETE ON poll_ballots FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER poll_tokens_las BEFORE UPDATE OR DELETE ON poll_tokens FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

-- En stängd omröstning öppnas aldrig igen, och nyckel, kanal och alternativ ändras inte.
CREATE FUNCTION poll_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.channel_id <> OLD.channel_id OR NEW.created_by <> OLD.created_by OR NEW.option_count <> OLD.option_count
     OR NEW.key_n <> OLD.key_n OR NEW.key_e <> OLD.key_e OR NEW.private_key_enc <> OLD.private_key_enc THEN
    RAISE EXCEPTION 'Omröstningen kan inte ändras' USING ERRCODE = '23514';
  END IF;
  IF OLD.closed_at IS NOT NULL AND NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
    RAISE EXCEPTION 'En stängd omröstning kan inte öppnas igen' USING ERRCODE = '23514';
  END IF;
  IF NEW.closes_at <> OLD.closes_at THEN
    RAISE EXCEPTION 'Sluttiden kan inte ändras' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER poll_rules BEFORE UPDATE ON polls FOR EACH ROW EXECUTE FUNCTION poll_rules();
CREATE TRIGGER polls_ingen_delete BEFORE DELETE ON polls FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

GRANT SELECT, INSERT, UPDATE ON polls TO trestad_app;
GRANT SELECT, INSERT ON poll_tokens, poll_ballots TO trestad_app;
GRANT EXECUTE ON FUNCTION poll_open(uuid), channel_readable_by(uuid, uuid), channel_writable_by(uuid, uuid) TO trestad_app;

-- Fas 3: direktmeddelanden och privata gruppchattar.
-- Medlemskapet bestäms här, i Trestads databas, och synkas till Matrix av API:t.
-- Ingen kan gå med i ett samtal genom att prata direkt med Matrix.

CREATE TABLE conversation_members (
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id),
  is_owner   boolean NOT NULL DEFAULT false,
  added_by   uuid REFERENCES users(id),
  added_at   timestamptz NOT NULL DEFAULT now(),
  left_at    timestamptz,
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX conversation_members_user ON conversation_members (user_id) WHERE left_at IS NULL;

-- Ett direktmeddelande mellan två personer finns bara en gång.
ALTER TABLE channels ADD COLUMN dm_key text;
CREATE UNIQUE INDEX channels_dm_key ON channels (dm_key) WHERE dm_key IS NOT NULL AND NOT is_archived;
ALTER TABLE channels ADD CONSTRAINT channels_dm_key_only_dm CHECK ((kind = 'dm') = (dm_key IS NOT NULL));
-- Samtal hör inte till någon kategori.
ALTER TABLE channels ADD CONSTRAINT channels_category_only_kanal CHECK (kind = 'kanal' OR category_id IS NULL);

-- Regler som gäller oavsett vad API:t gör:
--  * medlemmar läggs bara till i samtal, aldrig i kanaler (kanaler styrs av roller)
--  * ett DM har högst två medlemmar och kan inte få fler
--  * inaktiverade och raderade konton kan inte läggas till
CREATE FUNCTION conversation_member_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind text;
  v_count integer;
BEGIN
  SELECT kind INTO v_kind FROM channels WHERE id = NEW.channel_id;
  IF v_kind NOT IN ('dm', 'privat_grupp') THEN
    RAISE EXCEPTION 'Medlemmar kan bara läggas till i direktmeddelanden och gruppchattar' USING ERRCODE = '23514';
  END IF;
  IF NEW.left_at IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND status = 'aktiv') THEN
    RAISE EXCEPTION 'Kontot är inte aktivt' USING ERRCODE = '23514';
  END IF;
  IF v_kind = 'dm' THEN
    SELECT count(*) INTO v_count FROM conversation_members WHERE channel_id = NEW.channel_id AND user_id <> NEW.user_id;
    IF v_count >= 2 THEN
      RAISE EXCEPTION 'Ett direktmeddelande har bara två deltagare' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER conversation_member_rules BEFORE INSERT OR UPDATE ON conversation_members
  FOR EACH ROW EXECUTE FUNCTION conversation_member_rules();

GRANT SELECT, INSERT, UPDATE ON conversation_members TO trestad_app;

-- Samtal som användaren är med i just nu.
CREATE FUNCTION user_conversations(p_user uuid)
RETURNS TABLE (channel_id uuid, is_owner boolean)
LANGUAGE sql STABLE AS $$
  SELECT m.channel_id, m.is_owner
  FROM conversation_members m
  JOIN channels c ON c.id = m.channel_id AND c.kind IN ('dm', 'privat_grupp') AND NOT c.is_archived
  JOIN users u ON u.id = m.user_id AND u.status = 'aktiv'
  WHERE m.user_id = p_user AND m.left_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION user_conversations(uuid) TO trestad_app;

-- Offentliga gruppchattar och gruppbild.
--
-- En offentlig grupp syns för alla verifierade, och var och en kan själv gå med och lämna.
-- Att gå med i en grupp är inte en roll eller behörighet; det ger bara tillgång till gruppens rum.
-- Nya medlemmar ser bara meddelanden från när de gick med (krypteringen delar inte äldre nycklar).
--
-- Gruppbilden är en symbol och en färg, inte ett foto: rummets tillstånd i Matrix är inte
-- krypterat, och ett foto kan avslöja vilka som är med.

INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('group.create_public', 'Skapa offentliga gruppchattar', 'moderering', 100, true)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.key IN ('moderator', 'administrator', 'superadmin') AND p.key = 'group.create_public'
ON CONFLICT DO NOTHING;

-- ─────────── Gruppbild ───────────
ALTER TABLE channels ADD COLUMN avatar_emoji text CHECK (avatar_emoji IS NULL OR length(avatar_emoji) BETWEEN 1 AND 16);
ALTER TABLE channels ADD COLUMN avatar_color text CHECK (avatar_color IS NULL OR avatar_color IN ('natrium', 'brom', 'gront', 'bla', 'lila', 'gra'));
ALTER TABLE channels ADD CONSTRAINT channels_avatar_only_groups
  CHECK ((avatar_emoji IS NULL AND avatar_color IS NULL) OR kind IN ('privat_grupp', 'offentlig_grupp'));

-- ─────────── Typbyte ───────────
-- En grupp kan bli offentlig eller privat igen, men ingenting annat kan byta typ:
-- en kanal (rollstyrd) blir aldrig en grupp, och ett DM aldrig något annat.
CREATE FUNCTION channel_kind_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind <> OLD.kind AND NOT (NEW.kind IN ('privat_grupp', 'offentlig_grupp') AND OLD.kind IN ('privat_grupp', 'offentlig_grupp')) THEN
    RAISE EXCEPTION 'Bara en grupp kan byta mellan privat och offentlig' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channel_kind_rules BEFORE UPDATE OF kind ON channels
  FOR EACH ROW EXECUTE FUNCTION channel_kind_rules();

-- ─────────── Medlemskap ───────────
CREATE OR REPLACE FUNCTION user_conversations(p_user uuid)
RETURNS TABLE (channel_id uuid, is_owner boolean)
LANGUAGE sql STABLE AS $$
  SELECT m.channel_id, m.is_owner
  FROM conversation_members m
  JOIN channels c ON c.id = m.channel_id AND c.kind IN ('dm', 'privat_grupp', 'offentlig_grupp') AND NOT c.is_archived
  WHERE m.user_id = p_user AND m.left_at IS NULL AND user_is_verified(p_user)
$$;

CREATE OR REPLACE FUNCTION conversation_member_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind text;
  v_count integer;
BEGIN
  SELECT kind INTO v_kind FROM channels WHERE id = NEW.channel_id;
  IF v_kind NOT IN ('dm', 'privat_grupp', 'offentlig_grupp') THEN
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
  -- Den som går med själv i en offentlig grupp blir aldrig ägare.
  IF NEW.is_owner AND NEW.added_by IS NOT DISTINCT FROM NEW.user_id AND v_kind = 'offentlig_grupp'
     AND EXISTS (SELECT 1 FROM conversation_members WHERE channel_id = NEW.channel_id AND user_id <> NEW.user_id AND left_at IS NULL AND is_owner) THEN
    RAISE EXCEPTION 'Gruppen har redan en ägare' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Fas 3: en gemensam definition av kanalåtkomst.
-- Används både när kanallistan visas och när medlemskap i de krypterade
-- Matrix-rummen synkas, så att de två aldrig kan glida isär.

CREATE FUNCTION user_channel_access(p_user uuid)
RETURNS TABLE (channel_id uuid, can_view boolean, can_read boolean, can_write boolean, can_moderate boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT 1 FROM users WHERE id = p_user AND status = 'aktiv'),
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

GRANT EXECUTE ON FUNCTION user_channel_access(uuid) TO trestad_app;

-- Matrix-id sätts en gång och ändras aldrig.
CREATE FUNCTION matrix_id_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.matrix_user_id IS NOT NULL AND NEW.matrix_user_id IS DISTINCT FROM OLD.matrix_user_id THEN
    RAISE EXCEPTION 'Matrix-id kan inte ändras' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_matrix_id_immutable BEFORE UPDATE OF matrix_user_id ON users
  FOR EACH ROW EXECUTE FUNCTION matrix_id_immutable();

CREATE FUNCTION matrix_room_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.matrix_room_id IS NOT NULL AND NEW.matrix_room_id IS DISTINCT FROM OLD.matrix_room_id THEN
    RAISE EXCEPTION 'Matrix-rum kan inte bytas' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channels_matrix_room_immutable BEFORE UPDATE OF matrix_room_id ON channels
  FOR EACH ROW EXECUTE FUNCTION matrix_room_immutable();

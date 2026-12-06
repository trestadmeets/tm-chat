-- Trestad Meets – grundschema (Fas 2)
-- Körs av trestad_migrator (databasens ägare). API:t kör som trestad_app med begränsade rättigheter.
-- Säkerhetsregler ligger här i databasen som ett andra skyddslager bakom API:t.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- ═════════════════════════ Identitet ═════════════════════════
CREATE TABLE users (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username             citext NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_.-]{3,32}$'),
  email                citext UNIQUE,
  matrix_user_id       text UNIQUE,
  status               text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv','inaktiverad','raderad')),
  must_change_password boolean NOT NULL DEFAULT false,
  perm_version         integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz
);

CREATE TABLE user_profiles (
  user_id      uuid PRIMARY KEY REFERENCES users(id),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64),
  avatar_url   text,
  status_text  text CHECK (length(status_text) <= 128),
  theme        text NOT NULL DEFAULT 'mork' CHECK (theme IN ('mork','ljus','system'))
);

CREATE TABLE credentials (
  user_id       uuid PRIMARY KEY REFERENCES users(id),
  password_hash text NOT NULL,
  changed_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mfa_totp (
  user_id            uuid PRIMARY KEY REFERENCES users(id),
  secret_enc         bytea,              -- aktiv hemlighet, AES-256-GCM
  pending_secret_enc bytea,              -- under aktivering
  enabled_at         timestamptz,
  last_used_step     bigint              -- förhindrar återanvändning av samma kod
);

CREATE TABLE mfa_recovery_codes (
  id        bigserial PRIMARY KEY,
  user_id   uuid NOT NULL REFERENCES users(id),
  code_hash bytea NOT NULL,
  used_at   timestamptz
);
CREATE INDEX ON mfa_recovery_codes (user_id) WHERE used_at IS NULL;

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),
  token_hash   bytea NOT NULL UNIQUE,
  csrf_token   text NOT NULL,
  mfa_verified boolean NOT NULL DEFAULT false,
  user_agent   text,
  ip_prefix    inet,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_attempts (
  id            bigserial PRIMARY KEY,
  username_hash bytea NOT NULL,
  ip_prefix     inet,
  success       boolean NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON login_attempts (username_hash, created_at DESC);

CREATE TABLE invitations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  email      citext,
  max_uses   integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100),
  uses       integer NOT NULL DEFAULT 0 CHECK (uses <= max_uses),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
  -- Avsiktligt INGEN rollkolumn: en inbjudan ger alltid och endast BAS.
);

CREATE TABLE invitation_uses (
  invitation_id uuid NOT NULL REFERENCES invitations(id),
  user_id       uuid NOT NULL UNIQUE REFERENCES users(id),
  used_at       timestamptz NOT NULL DEFAULT now()
);

-- ═════════════════════════ Roller & behörigheter ═════════════════════════
CREATE TABLE permissions (
  id                    serial PRIMARY KEY,
  key                   text NOT NULL UNIQUE CHECK (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  label                 text NOT NULL,
  category              text NOT NULL,
  grant_rank            integer NOT NULL,
  requires_verification boolean NOT NULL
);

CREATE TABLE roles (
  id                    serial PRIMARY KEY,
  key                   text NOT NULL UNIQUE,
  name                  text NOT NULL,
  rank                  integer NOT NULL CHECK (rank BETWEEN 0 AND 100),
  requires_verification boolean NOT NULL,
  assign_permission     text REFERENCES permissions(key)
);

CREATE TABLE role_permissions (
  role_id       integer NOT NULL REFERENCES roles(id),
  permission_id integer NOT NULL REFERENCES permissions(id),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE user_roles (
  id            bigserial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id),
  role_id       integer NOT NULL REFERENCES roles(id),
  granted_by    uuid REFERENCES users(id),
  granted_at    timestamptz NOT NULL DEFAULT now(),
  note          text CHECK (length(note) <= 1000),
  revoked_by    uuid REFERENCES users(id),
  revoked_at    timestamptz,
  revoke_reason text CHECK (length(revoke_reason) <= 1000),
  CONSTRAINT ingen_sjalvtilldelning  CHECK (granted_by IS DISTINCT FROM user_id),
  CONSTRAINT ingen_sjalvaterkallning CHECK (revoked_by IS DISTINCT FROM user_id),
  CONSTRAINT aterkallning_komplett   CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) OR (revoked_at IS NOT NULL AND revoked_by IS NULL AND revoke_reason = 'konto_raderat'))
);
CREATE UNIQUE INDEX user_roles_en_aktiv ON user_roles (user_id, role_id) WHERE revoked_at IS NULL;

CREATE TABLE user_permission_overrides (
  id            bigserial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id),
  permission_id integer NOT NULL REFERENCES permissions(id),
  effect        text NOT NULL CHECK (effect IN ('allow','deny')),
  granted_by    uuid NOT NULL REFERENCES users(id),
  granted_at    timestamptz NOT NULL DEFAULT now(),
  revoked_by    uuid REFERENCES users(id),
  revoked_at    timestamptz,
  CONSTRAINT ingen_sjalvtilldelning  CHECK (granted_by <> user_id),
  CONSTRAINT ingen_sjalvaterkallning CHECK (revoked_by IS DISTINCT FROM user_id),
  CONSTRAINT aterkallning_komplett   CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX overrides_en_aktiv ON user_permission_overrides (user_id, permission_id) WHERE revoked_at IS NULL;

-- ═════════════════════════ Verifiering ═════════════════════════
CREATE TABLE user_verifications (
  user_id    uuid PRIMARY KEY REFERENCES users(id),
  status     text NOT NULL DEFAULT 'ej_verifierad'
             CHECK (status IN ('ej_verifierad','vantar_fysisk_verifiering','verifierad','avslagen','aterkallad')),
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  verified_by uuid REFERENCES users(id),
  note       text CHECK (length(note) <= 1000),
  CONSTRAINT ingen_sjalvverifiering CHECK (changed_by IS DISTINCT FROM user_id)
);

CREATE TABLE verification_events (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id),
  performed_by uuid REFERENCES users(id),   -- NULL endast vid installationens första superadmin
  action       text NOT NULL CHECK (action IN ('markera_vantande','verifiera','avsla','aterkalla')),
  old_status   text NOT NULL,
  new_status   text NOT NULL,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (performed_by IS DISTINCT FROM user_id)
);

-- ═════════════════════════ Kanaler (struktur; meddelanden kommer i Fas 3 via Matrix) ═════════════════════════
CREATE TABLE channel_categories (
  id         serial PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE channels (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  matrix_room_id text UNIQUE,
  kind           text NOT NULL CHECK (kind IN ('kanal','privat_grupp','offentlig_grupp','dm')),
  category_id    integer REFERENCES channel_categories(id),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description    text CHECK (length(description) <= 1024),
  avatar_url     text,
  sort_order     integer NOT NULL DEFAULT 0,
  is_hidden      boolean NOT NULL DEFAULT false,
  is_archived    boolean NOT NULL DEFAULT false,
  is_locked      boolean NOT NULL DEFAULT false,
  is_encrypted   boolean NOT NULL DEFAULT true CHECK (is_encrypted),
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel_role_access (
  channel_id   uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  role_id      integer NOT NULL REFERENCES roles(id),
  can_view     boolean NOT NULL DEFAULT false,
  can_read     boolean NOT NULL DEFAULT false,
  can_write    boolean NOT NULL DEFAULT false,
  can_moderate boolean NOT NULL DEFAULT false,
  PRIMARY KEY (channel_id, role_id),
  CHECK (NOT can_write OR can_read),
  CHECK (NOT can_read OR can_view)
);

CREATE TABLE channel_user_access (
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id),
  effect     text NOT NULL CHECK (effect IN ('allow','deny')),
  can_read   boolean NOT NULL DEFAULT true,
  can_write  boolean NOT NULL DEFAULT false,
  granted_by uuid NOT NULL REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id),
  CHECK (granted_by <> user_id)
);

-- ═════════════════════════ Loggar ═════════════════════════
CREATE TABLE audit_log (
  id             bigserial PRIMARY KEY,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id       uuid REFERENCES users(id),
  action         text NOT NULL,
  target_user_id uuid REFERENCES users(id),
  target_type    text,
  target_id      text,
  before         jsonb,
  after          jsonb,
  ip_prefix      inet,
  prev_hash      bytea,
  hash           bytea NOT NULL
);
CREATE INDEX ON audit_log (target_user_id, id DESC);
CREATE INDEX ON audit_log (action, id DESC);

CREATE TABLE security_log (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id    uuid REFERENCES users(id),
  event      text NOT NULL,
  ip_prefix  inet,
  details    jsonb
);

-- ═════════════════════════ Hjälpfunktioner ═════════════════════════

-- Aktiva och verksamma roller. Villkorade roller räknas bara när personen är verifierad
-- och kontot är aktivt.
CREATE FUNCTION effective_roles(p_user uuid) RETURNS TABLE (role_id integer, key text, rank integer)
LANGUAGE sql STABLE AS $$
  SELECT r.id, r.key, r.rank
  FROM user_roles ur
  JOIN roles r ON r.id = ur.role_id
  JOIN users u ON u.id = ur.user_id AND u.status = 'aktiv'
  LEFT JOIN user_verifications v ON v.user_id = ur.user_id
  WHERE ur.user_id = p_user
    AND ur.revoked_at IS NULL
    AND (NOT r.requires_verification OR v.status = 'verifierad')
$$;

CREATE FUNCTION effective_permissions(p_user uuid) RETURNS TABLE (key text)
LANGUAGE sql STABLE AS $$
  WITH verified AS (
    SELECT coalesce((SELECT status = 'verifierad' FROM user_verifications WHERE user_id = p_user), false) AS ok
  ),
  active AS (SELECT 1 FROM users WHERE id = p_user AND status = 'aktiv'),
  allowed AS (
    SELECT p.key FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
    WHERE rp.role_id IN (SELECT role_id FROM effective_roles(p_user))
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

-- Högsta rank bland personens aktiva rolltilldelningar (oavsett verifiering).
-- Används för att avgöra vem som får hantera vem.
CREATE FUNCTION assigned_rank(p_user uuid) RETURNS integer
LANGUAGE sql STABLE AS $$
  SELECT coalesce(max(r.rank), 0) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
  WHERE ur.user_id = p_user AND ur.revoked_at IS NULL
$$;

-- Får actor hantera target? Kräver högre rank, eller att actor är (verksam) superadmin.
CREATE FUNCTION can_manage(p_actor uuid, p_target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_actor IS DISTINCT FROM p_target AND (
    coalesce((SELECT max(rank) FROM effective_roles(p_actor)), 0) > assigned_rank(p_target)
    OR EXISTS (SELECT 1 FROM effective_roles(p_actor) WHERE key = 'superadmin')
  )
$$;

CREATE FUNCTION audit_ip() RETURNS inet LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN nullif(current_setting('tm.ip', true), '')::inet;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- ═════════════════════════ Triggers: revisionslogg ═════════════════════════
CREATE FUNCTION trg_audit_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_log_chain'));
  SELECT hash INTO NEW.prev_hash FROM audit_log ORDER BY id DESC LIMIT 1;
  NEW.created_at := clock_timestamp();
  NEW.hash := digest(
    coalesce(encode(NEW.prev_hash, 'hex'), '') || '|' || NEW.id::text || '|' ||
    to_char(NEW.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' ||
    coalesce(NEW.actor_id::text, 'system') || '|' || NEW.action || '|' ||
    coalesce(NEW.target_user_id::text, '') || '|' || coalesce(NEW.target_type, '') || '|' ||
    coalesce(NEW.target_id, '') || '|' || coalesce(NEW.before::text, '') || '|' || coalesce(NEW.after::text, ''),
    'sha256');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_log_hash BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_audit_hash();

-- Returnerar id för första post där kedjan är bruten, eller NULL om allt stämmer.
CREATE FUNCTION audit_verify_chain() RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE r record; prev bytea := NULL; expected bytea;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY id LOOP
    expected := digest(
      coalesce(encode(prev, 'hex'), '') || '|' || r.id::text || '|' ||
      to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' ||
      coalesce(r.actor_id::text, 'system') || '|' || r.action || '|' ||
      coalesce(r.target_user_id::text, '') || '|' || coalesce(r.target_type, '') || '|' ||
      coalesce(r.target_id, '') || '|' || coalesce(r.before::text, '') || '|' || coalesce(r.after::text, ''),
      'sha256');
    IF r.prev_hash IS DISTINCT FROM prev OR r.hash <> expected THEN RETURN r.id; END IF;
    prev := r.hash;
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION trg_forbjud_andring() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Tabellen % får inte ändras eller raderas', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_log_las BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER audit_log_las_trunc BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER verification_events_las BEFORE UPDATE OR DELETE ON verification_events FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER verification_events_las_trunc BEFORE TRUNCATE ON verification_events FOR EACH STATEMENT EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER security_log_las BEFORE UPDATE OR DELETE ON security_log FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER user_roles_ingen_delete BEFORE DELETE ON user_roles FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER overrides_ingen_delete BEFORE DELETE ON user_permission_overrides FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER user_roles_ingen_trunc BEFORE TRUNCATE ON user_roles FOR EACH STATEMENT EXECUTE FUNCTION trg_forbjud_andring();

-- ═════════════════════════ Triggers: rolltilldelning ═════════════════════════
CREATE FUNCTION trg_user_roles_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r roles%ROWTYPE; v_status text; u_status text;
BEGIN
  SELECT * INTO r FROM roles WHERE id = NEW.role_id;
  SELECT status INTO u_status FROM users WHERE id = NEW.user_id;
  IF u_status <> 'aktiv' THEN
    RAISE EXCEPTION 'Roller kan bara tilldelas aktiva konton' USING ERRCODE = 'check_violation';
  END IF;

  -- Systemtilldelning utan administratör: endast BAS vid registrering,
  -- eller allra första superadmin vid installation.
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
    -- Tilldelaren måste själv ha behörigheten att tilldela rollen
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
CREATE TRIGGER user_roles_insert BEFORE INSERT ON user_roles FOR EACH ROW EXECUTE FUNCTION trg_user_roles_insert();

-- En tilldelning kan bara återkallas, aldrig skrivas om.
CREATE FUNCTION trg_user_roles_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.role_id <> OLD.role_id OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
     OR NEW.granted_at <> OLD.granted_at OR NEW.note IS DISTINCT FROM OLD.note OR NEW.id <> OLD.id THEN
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
  ELSIF NEW.revoked_at IS NOT NULL AND (SELECT status FROM users WHERE id = OLD.user_id) <> 'raderad' THEN
    RAISE EXCEPTION 'Återkallning utan administratör är bara tillåten för raderade konton' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_roles_update BEFORE UPDATE ON user_roles FOR EACH ROW EXECUTE FUNCTION trg_user_roles_update();

CREATE FUNCTION trg_overrides_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p permissions%ROWTYPE; actor_rank integer;
BEGIN
  SELECT * INTO p FROM permissions WHERE id = NEW.permission_id;
  IF NOT EXISTS (SELECT 1 FROM effective_permissions(NEW.granted_by) x WHERE x.key = 'permission.override.manage')
     OR NOT can_manage(NEW.granted_by, NEW.user_id) THEN
    RAISE EXCEPTION 'Saknar behörighet att sätta undantag för denna användare' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.effect = 'allow' THEN
    SELECT coalesce(max(rank), 0) INTO actor_rank FROM effective_roles(NEW.granted_by);
    IF actor_rank < p.grant_rank OR NOT EXISTS (SELECT 1 FROM effective_permissions(NEW.granted_by) x WHERE x.key = p.key) THEN
      RAISE EXCEPTION 'Behörigheten % kan inte ges som undantag av denna administratör', p.key USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER overrides_insert BEFORE INSERT ON user_permission_overrides FOR EACH ROW EXECUTE FUNCTION trg_overrides_insert();

CREATE FUNCTION trg_overrides_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.permission_id <> OLD.permission_id OR NEW.effect <> OLD.effect
     OR NEW.granted_by <> OLD.granted_by OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Ett behörighetsundantag kan inte ändras, bara återkallas' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER overrides_update BEFORE UPDATE ON user_permission_overrides FOR EACH ROW EXECUTE FUNCTION trg_overrides_update();

-- ═════════════════════════ Triggers: behörighetsversion ═════════════════════════
-- Varje ändring som kan påverka behörigheter räknar upp users.perm_version.
-- Cachen i Redis är nycklad på versionen, så gamla behörigheter används aldrig.
CREATE FUNCTION trg_bump_perm_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE users SET perm_version = perm_version + 1 WHERE id = NEW.user_id;
  RETURN NEW;
END $$;
CREATE TRIGGER user_roles_bump AFTER INSERT OR UPDATE ON user_roles FOR EACH ROW EXECUTE FUNCTION trg_bump_perm_version();
CREATE TRIGGER overrides_bump AFTER INSERT OR UPDATE ON user_permission_overrides FOR EACH ROW EXECUTE FUNCTION trg_bump_perm_version();
CREATE TRIGGER verification_bump AFTER INSERT OR UPDATE ON user_verifications FOR EACH ROW EXECUTE FUNCTION trg_bump_perm_version();

CREATE FUNCTION trg_users_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.perm_version := OLD.perm_version + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_status BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION trg_users_status();

-- ═════════════════════════ Triggers: automatisk revisionsloggning ═════════════════════════
-- Rolländringar, undantag och verifieringar loggas av databasen själv,
-- så att ingen kodväg kan ändra behörigheter utan spår.
CREATE FUNCTION trg_audit_user_roles() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rkey text;
BEGIN
  SELECT key INTO rkey FROM roles WHERE id = NEW.role_id;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit_log (actor_id, action, target_user_id, target_type, target_id, before, after, ip_prefix)
    VALUES (NEW.granted_by, 'roll.tilldelad', NEW.user_id, 'roll', rkey,
            jsonb_build_object('aktiv', false), jsonb_build_object('aktiv', true, 'anteckning', NEW.note), audit_ip());
  ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    INSERT INTO audit_log (actor_id, action, target_user_id, target_type, target_id, before, after, ip_prefix)
    VALUES (NEW.revoked_by, 'roll.aterkallad', NEW.user_id, 'roll', rkey,
            jsonb_build_object('aktiv', true), jsonb_build_object('aktiv', false, 'orsak', NEW.revoke_reason), audit_ip());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_roles_audit AFTER INSERT OR UPDATE ON user_roles FOR EACH ROW EXECUTE FUNCTION trg_audit_user_roles();

CREATE FUNCTION trg_audit_overrides() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pkey text;
BEGIN
  SELECT key INTO pkey FROM permissions WHERE id = NEW.permission_id;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit_log (actor_id, action, target_user_id, target_type, target_id, before, after, ip_prefix)
    VALUES (NEW.granted_by, 'behorighet.undantag_satt', NEW.user_id, 'behorighet', pkey,
            NULL, jsonb_build_object('effekt', NEW.effect), audit_ip());
  ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    INSERT INTO audit_log (actor_id, action, target_user_id, target_type, target_id, before, after, ip_prefix)
    VALUES (NEW.revoked_by, 'behorighet.undantag_borttaget', NEW.user_id, 'behorighet', pkey,
            jsonb_build_object('effekt', NEW.effect), NULL, audit_ip());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER overrides_audit AFTER INSERT OR UPDATE ON user_permission_overrides FOR EACH ROW EXECUTE FUNCTION trg_audit_overrides();

CREATE FUNCTION trg_audit_verification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO audit_log (actor_id, action, target_user_id, target_type, target_id, before, after, ip_prefix)
    VALUES (NEW.changed_by, 'verifiering.andrad', NEW.user_id, 'verifiering', NULL,
            jsonb_build_object('status', OLD.status), jsonb_build_object('status', NEW.status, 'anteckning', NEW.note), audit_ip());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER verification_audit AFTER UPDATE ON user_verifications FOR EACH ROW EXECUTE FUNCTION trg_audit_verification();

-- Ändring av verifiering kräver behörighet (utom installationens första superadmin)
CREATE FUNCTION trg_verification_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.changed_by IS NULL THEN
      IF NOT (NEW.status = 'verifierad' AND NOT EXISTS (
          SELECT 1 FROM user_roles ur JOIN roles x ON x.id = ur.role_id
          WHERE x.key = 'superadmin' AND ur.revoked_at IS NULL)) THEN
        RAISE EXCEPTION 'Verifiering måste utföras av en administratör' USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM effective_permissions(NEW.changed_by) p WHERE p.key = 'verification.manage')
       OR NOT can_manage(NEW.changed_by, NEW.user_id) THEN
      RAISE EXCEPTION 'Saknar behörighet att ändra denna verifiering' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER verification_guard BEFORE UPDATE ON user_verifications FOR EACH ROW EXECUTE FUNCTION trg_verification_guard();

-- ═════════════════════════ Rättigheter för applikationsrollen ═════════════════════════
GRANT USAGE ON SCHEMA public TO trestad_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO trestad_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO trestad_app;
GRANT DELETE ON sessions, login_attempts, channel_user_access, channel_role_access, mfa_recovery_codes TO trestad_app;
REVOKE UPDATE ON audit_log, verification_events, security_log, invitation_uses FROM trestad_app;
REVOKE INSERT, UPDATE ON roles, permissions, role_permissions, channel_categories FROM trestad_app;
REVOKE ALL ON schema_migrations FROM trestad_app;

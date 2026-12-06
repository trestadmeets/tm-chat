-- Trestad Meets – schemautkast (Fas 1)
-- Kärnan för identitet, roller, verifiering, listor och revisionslogg.
-- I Fas 2 överförs detta till Drizzle-migreringar. Triggers och constraints behålls som rå SQL.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- ───────────────────────── Identitet ─────────────────────────
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username       citext NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_.-]{3,32}$'),
  email          citext UNIQUE,
  matrix_user_id text UNIQUE,
  status         text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv','inaktiverad','raderad')),
  perm_version   integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz
);

CREATE TABLE user_profiles (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64),
  avatar_url   text,
  status_text  text CHECK (length(status_text) <= 128),
  theme        text NOT NULL DEFAULT 'mork' CHECK (theme IN ('mork','ljus','system'))
);

CREATE TABLE credentials (
  user_id       uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash text NOT NULL,             -- Argon2id
  changed_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,      -- SHA-256 av opak token; token lagras aldrig
  perm_version integer NOT NULL,
  device_label text,
  ip_prefix    inet,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);

CREATE TABLE invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  bytea NOT NULL UNIQUE,
  created_by  uuid NOT NULL REFERENCES users(id),
  email       citext,
  max_uses    integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100),
  uses        integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
  -- Avsiktligt INGEN kolumn för roll: en inbjudan ger alltid och endast BAS.
);

-- ───────────────────────── Roller & behörigheter ─────────────────────────
CREATE TABLE permissions (
  id          serial PRIMARY KEY,
  key         text NOT NULL UNIQUE CHECK (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  description text NOT NULL,
  category    text NOT NULL
);

CREATE TABLE roles (
  id                    serial PRIMARY KEY,
  key                   text NOT NULL UNIQUE,
  name                  text NOT NULL,
  rank                  integer NOT NULL,
  requires_verification boolean NOT NULL DEFAULT true,
  assign_permission     text REFERENCES permissions(key), -- NULL = kan inte tilldelas manuellt (BAS)
  is_system             boolean NOT NULL DEFAULT false
);

CREATE TABLE role_permissions (
  role_id       integer REFERENCES roles(id) ON DELETE CASCADE,
  permission_id integer REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE user_roles (
  id            bigserial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id       integer NOT NULL REFERENCES roles(id),
  granted_by    uuid REFERENCES users(id),          -- NULL endast för systemets BAS-tilldelning och bootstrap
  granted_at    timestamptz NOT NULL DEFAULT now(),
  note          text,
  revoked_by    uuid REFERENCES users(id),
  revoked_at    timestamptz,
  revoke_reason text,
  CONSTRAINT ingen_sjalvtilldelning  CHECK (granted_by IS DISTINCT FROM user_id),
  CONSTRAINT ingen_sjalvaterkallning CHECK (revoked_by IS DISTINCT FROM user_id),
  CONSTRAINT aterkallning_komplett   CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) OR granted_by IS NULL)
);
CREATE UNIQUE INDEX user_roles_en_aktiv ON user_roles (user_id, role_id) WHERE revoked_at IS NULL;

CREATE TABLE user_permission_overrides (
  id            bigserial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_id integer NOT NULL REFERENCES permissions(id),
  effect        text NOT NULL CHECK (effect IN ('allow','deny')),
  granted_by    uuid NOT NULL REFERENCES users(id),
  granted_at    timestamptz NOT NULL DEFAULT now(),
  revoked_by    uuid REFERENCES users(id),
  revoked_at    timestamptz,
  CONSTRAINT ingen_sjalvtilldelning CHECK (granted_by <> user_id)
);
CREATE UNIQUE INDEX overrides_en_aktiv ON user_permission_overrides (user_id, permission_id) WHERE revoked_at IS NULL;

-- ───────────────────────── Verifiering ─────────────────────────
CREATE TABLE user_verifications (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'ej_verifierad'
             CHECK (status IN ('ej_verifierad','vantar_fysisk_verifiering','verifierad','avslagen','aterkallad')),
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now(),
  note       text,
  CONSTRAINT ingen_sjalvverifiering CHECK (changed_by IS DISTINCT FROM user_id)
);

CREATE TABLE verification_events (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  performed_by uuid NOT NULL REFERENCES users(id),
  action      text NOT NULL CHECK (action IN ('markera_vantande','verifiera','avsla','aterkalla')),
  old_status  text NOT NULL,
  new_status  text NOT NULL,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (performed_by <> user_id)
);

-- Villkorade roller kräver verifierad status
CREATE FUNCTION trg_kontrollera_verifiering() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kraver boolean; st text;
BEGIN
  IF NEW.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT requires_verification INTO kraver FROM roles WHERE id = NEW.role_id;
  IF kraver THEN
    SELECT status INTO st FROM user_verifications WHERE user_id = NEW.user_id;
    IF st IS DISTINCT FROM 'verifierad' THEN
      RAISE EXCEPTION 'Rollen kräver att användaren är verifierad (nuvarande status: %)', coalesce(st,'saknas')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_roles_verifiering BEFORE INSERT OR UPDATE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION trg_kontrollera_verifiering();

-- BAS kan inte återkallas på ett aktivt konto
CREATE FUNCTION trg_skydda_bas() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT key FROM roles WHERE id = OLD.role_id) = 'bas'
     AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
     AND (SELECT status FROM users WHERE id = OLD.user_id) <> 'raderad' THEN
    RAISE EXCEPTION 'BAS-rollen kan inte tas bort från ett aktivt konto' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_roles_skydda_bas BEFORE UPDATE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION trg_skydda_bas();

-- Rader i user_roles raderas aldrig: historik bevaras
CREATE FUNCTION trg_forbjud_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Tabellen % är append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER user_roles_ingen_delete BEFORE DELETE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION trg_forbjud_delete();

-- ───────────────────────── Kanaler ─────────────────────────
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
  is_hidden      boolean NOT NULL DEFAULT false,
  is_archived    boolean NOT NULL DEFAULT false,
  is_locked      boolean NOT NULL DEFAULT false,
  is_encrypted   boolean NOT NULL DEFAULT true CHECK (is_encrypted),  -- kryptering kan aldrig stängas av
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel_role_access (
  channel_id   uuid REFERENCES channels(id) ON DELETE CASCADE,
  role_id      integer REFERENCES roles(id) ON DELETE CASCADE,
  can_view     boolean NOT NULL DEFAULT false,
  can_read     boolean NOT NULL DEFAULT false,
  can_write    boolean NOT NULL DEFAULT false,
  can_moderate boolean NOT NULL DEFAULT false,
  PRIMARY KEY (channel_id, role_id),
  CHECK (NOT can_write OR can_read), CHECK (NOT can_read OR can_view)
);

CREATE TABLE channel_user_access (
  channel_id uuid REFERENCES channels(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  effect     text NOT NULL CHECK (effect IN ('allow','deny')),
  can_read   boolean NOT NULL DEFAULT true,
  can_write  boolean NOT NULL DEFAULT false,
  granted_by uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (channel_id, user_id)
);

-- ───────────────────────── Förarregister & listor ─────────────────────────
CREATE TABLE driver_profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vehicle        text,
  vehicle_model  text,
  reg_number_enc bytea,   -- fältkrypterat (AES-256-GCM, nyckel utanför databasen)
  contact_enc    bytea,
  status         text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv','vilande','avstangd')),
  updated_by     uuid REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE driver_notes (
  id         bigserial PRIMARY KEY,
  driver_id  uuid NOT NULL REFERENCES driver_profiles(user_id) ON DELETE CASCADE,
  author_id  uuid NOT NULL REFERENCES users(id),
  body_enc   bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE evenings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date        date NOT NULL,
  title       text NOT NULL,
  description text,
  status      text NOT NULL DEFAULT 'planerad' CHECK (status IN ('planerad','bekraftad','genomford','installd')),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE evening_participants (
  evening_id uuid REFERENCES evenings(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  part       text NOT NULL CHECK (part IN ('forare','deltagare')),
  status     text NOT NULL DEFAULT 'anmald_av_admin' CHECK (status IN ('anmald_av_admin','bekraftad','reserv','franvarande')),
  added_by   uuid NOT NULL REFERENCES users(id),
  added_at   timestamptz NOT NULL DEFAULT now(),
  note       text,
  PRIMARY KEY (evening_id, user_id),
  CONSTRAINT ingen_sjalvregistrering CHECK (added_by <> user_id)
);

CREATE TABLE seasons (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL UNIQUE,
  starts_on  date NOT NULL,
  ends_on    date NOT NULL CHECK (ends_on >= starts_on),
  status     text NOT NULL DEFAULT 'kommande' CHECK (status IN ('kommande','aktiv','avslutad')),
  created_by uuid NOT NULL REFERENCES users(id)
);

CREATE TABLE season_participants (
  season_id uuid REFERENCES seasons(id) ON DELETE CASCADE,
  user_id   uuid REFERENCES users(id) ON DELETE CASCADE,
  status    text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv','inaktiv')),
  added_by  uuid NOT NULL REFERENCES users(id),
  added_at  timestamptz NOT NULL DEFAULT now(),
  note      text,
  PRIMARY KEY (season_id, user_id),
  CONSTRAINT ingen_sjalvregistrering CHECK (added_by <> user_id)
);

-- ───────────────────────── Moderering ─────────────────────────
CREATE TABLE reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id       uuid NOT NULL REFERENCES users(id),
  matrix_event_id   text NOT NULL,
  matrix_room_id    text NOT NULL,
  reason            text NOT NULL,
  disclosed_content_enc bytea,     -- innehåll som rapportören frivilligt delar
  status            text NOT NULL DEFAULT 'ny' CHECK (status IN ('ny','under_behandling','atgardad','avvisad')),
  handled_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE warnings (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  issued_by  uuid NOT NULL REFERENCES users(id),
  reason     text NOT NULL,
  severity   text NOT NULL CHECK (severity IN ('lag','medel','hog')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (issued_by <> user_id)
);

-- ───────────────────────── Revisionslogg (append-only, hashkedjad) ─────────────────────────
CREATE TABLE audit_log (
  id             bigserial PRIMARY KEY,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id       uuid REFERENCES users(id),     -- NULL = systemet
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

CREATE FUNCTION trg_audit_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_log_chain'));
  SELECT hash INTO NEW.prev_hash FROM audit_log ORDER BY id DESC LIMIT 1;
  NEW.hash := digest(
    coalesce(encode(NEW.prev_hash,'hex'),'') || '|' || NEW.created_at::text || '|' ||
    coalesce(NEW.actor_id::text,'system') || '|' || NEW.action || '|' ||
    coalesce(NEW.target_user_id::text,'') || '|' || coalesce(NEW.target_type,'') || '|' ||
    coalesce(NEW.target_id,'') || '|' || coalesce(NEW.before::text,'') || '|' || coalesce(NEW.after::text,''),
    'sha256');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_log_hash BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_audit_hash();

CREATE FUNCTION trg_forbjud_andring() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Tabellen % får inte ändras eller raderas', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_log_las BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER audit_log_las_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION trg_forbjud_andring();
CREATE TRIGGER verification_events_las BEFORE UPDATE OR DELETE ON verification_events FOR EACH ROW EXECUTE FUNCTION trg_forbjud_andring();

-- ───────────────────────── Databasroller ─────────────────────────
-- trestad_app: den roll API:t kör som. Kan inte ändra schema, revisionslogg eller historik.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'trestad_app') THEN
    CREATE ROLE trestad_app NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO trestad_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO trestad_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO trestad_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log, verification_events FROM trestad_app;
REVOKE DELETE, TRUNCATE ON user_roles FROM trestad_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON roles, permissions, role_permissions FROM trestad_app;

-- ───────────────────────── Grunddata (struktur, inga användare) ─────────────────────────
INSERT INTO permissions (key, description, category) VALUES
  ('role.assign.forare','Tilldela/ta bort FÖRARE','roller'),
  ('role.assign.kvallslista','Tilldela/ta bort KVÄLLSLISTA','roller'),
  ('role.assign.sasongslista','Tilldela/ta bort SÄSONGSLISTA','roller'),
  ('role.assign.moderator','Tilldela/ta bort MODERATOR','roller'),
  ('role.assign.administrator','Tilldela/ta bort ADMINISTRATÖR','roller'),
  ('role.assign.superadmin','Tilldela/ta bort SUPERADMIN','roller'),
  ('channel.public.read','Läsa allmänna kanaler','kanaler'),
  ('channel.public.write','Skriva i allmänna kanaler','kanaler'),
  ('channel.driver.read','Läsa förarkanaler','kanaler'),
  ('channel.driver.write','Skriva i förarkanaler','kanaler'),
  ('evening.view','Se kvällslistan','listor'),
  ('evening.manage','Hantera kvällslistan','listor'),
  ('season.view','Se säsongslistan','listor'),
  ('season.manage','Hantera säsongslistan','listor'),
  ('verification.manage','Hantera verifieringar','admin'),
  ('admin.panel.access','Öppna adminpanelen','admin');

INSERT INTO roles (key, name, rank, requires_verification, assign_permission, is_system) VALUES
  ('bas','BAS',0,false,NULL,true),
  ('forare','FÖRARE',10,true,'role.assign.forare',true),
  ('kvallslista','KVÄLLSLISTA',10,true,'role.assign.kvallslista',true),
  ('sasongslista','SÄSONGSLISTA',10,true,'role.assign.sasongslista',true),
  ('moderator','MODERATOR',50,true,'role.assign.moderator',true),
  ('administrator','ADMINISTRATÖR',80,true,'role.assign.administrator',true),
  ('superadmin','SUPERADMIN',100,true,'role.assign.superadmin',true);

INSERT INTO channel_categories (name, sort_order) VALUES ('ALLMÄNT',1),('INTERNT',2),('ADMIN',3);

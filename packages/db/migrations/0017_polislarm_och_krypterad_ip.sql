-- 1. POLIS-larm: administratörer och superadmin skickar en färdig bild till alla infokanaler
--    (Förarlista, Kvällslista, Säsongslista och de tävlingskanaler som finns) med en knapp.
-- 2. IP-adresser sparas bara krypterade. Redan förut sparades aldrig hela adressen, bara nätet
--    (/24 för IPv4, /48 för IPv6). Nu krypteras även nätet (AES-256-GCM) i API:t innan det når
--    databasen, i sessioner, inloggningsförsök, säkerhetsloggen och revisionsloggen.

-- ─────────── POLIS-larm ───────────
INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('alert.police', 'Skicka POLIS-larm till infokanalerna', 'admin', 100, true)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.key IN ('administrator', 'superadmin') AND p.key = 'alert.police'
ON CONFLICT DO NOTHING;

-- ─────────── Krypterade IP-nät ───────────
ALTER TABLE sessions       ADD COLUMN ip_enc bytea;
ALTER TABLE login_attempts ADD COLUMN ip_enc bytea;
ALTER TABLE audit_log      ADD COLUMN ip_enc bytea;
ALTER TABLE security_log   ADD COLUMN ip_enc bytea;

-- Databasens egna loggtriggers fick förut IP-nätet i klartext (tm.ip). Nu får de det krypterade
-- värdet (hex) och sparar det i ip_enc. Klartextkolumnen ip_prefix är alltid tom.
CREATE OR REPLACE FUNCTION audit_ip() RETURNS inet LANGUAGE sql STABLE AS $$ SELECT NULL::inet $$;

CREATE FUNCTION audit_ip_enc() RETURNS bytea LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN decode(nullif(current_setting('tm.ip', true), ''), 'hex');
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE FUNCTION trg_ip_krypterad() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.ip_prefix := NULL;
  IF NEW.ip_enc IS NULL THEN NEW.ip_enc := audit_ip_enc(); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sessions_ip       BEFORE INSERT ON sessions                FOR EACH ROW EXECUTE FUNCTION trg_ip_krypterad();
CREATE TRIGGER login_attempts_ip BEFORE INSERT ON login_attempts          FOR EACH ROW EXECUTE FUNCTION trg_ip_krypterad();
CREATE TRIGGER audit_log_ip      BEFORE INSERT ON audit_log                FOR EACH ROW EXECUTE FUNCTION trg_ip_krypterad();
CREATE TRIGGER security_log_ip   BEFORE INSERT ON security_log             FOR EACH ROW EXECUTE FUNCTION trg_ip_krypterad();

-- Sessioner och inloggningsförsök är kortlivade: äldre klartext tas bort direkt.
UPDATE sessions SET ip_prefix = NULL WHERE ip_prefix IS NOT NULL;
UPDATE login_attempts SET ip_prefix = NULL WHERE ip_prefix IS NOT NULL;

-- Revisions- och säkerhetsloggen kan fortfarande inte ändras eller raderas. Det enda som tillåts är
-- att API:t, en gång per post, byter ett äldre IP-nät i klartext mot samma nät krypterat. Allt annat i
-- posten måste vara oförändrat, så hashkedjan (som inte omfattar IP) påverkas inte.
CREATE FUNCTION trg_logg_las() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.ip_prefix IS NOT NULL AND NEW.ip_prefix IS NULL
     AND OLD.ip_enc IS NULL AND NEW.ip_enc IS NOT NULL
     AND (to_jsonb(NEW) - 'ip_prefix' - 'ip_enc') = (to_jsonb(OLD) - 'ip_prefix' - 'ip_enc') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Tabellen % får inte ändras eller raderas', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER audit_log_las ON audit_log;
DROP TRIGGER security_log_las ON security_log;
CREATE TRIGGER audit_log_las BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_logg_las();
CREATE TRIGGER security_log_las BEFORE UPDATE OR DELETE ON security_log FOR EACH ROW EXECUTE FUNCTION trg_logg_las();

-- API:t har ingen UPDATE-rätt på loggarna. Bytet görs bara genom den här funktionen.
CREATE FUNCTION log_seal_ip(p_table text, p_id bigint, p_enc bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_enc IS NULL THEN RAISE EXCEPTION 'Krypterat värde saknas' USING ERRCODE = '22004'; END IF;
  IF p_table = 'audit_log' THEN
    UPDATE audit_log SET ip_enc = p_enc, ip_prefix = NULL WHERE id = p_id AND ip_prefix IS NOT NULL AND ip_enc IS NULL;
  ELSIF p_table = 'security_log' THEN
    UPDATE security_log SET ip_enc = p_enc, ip_prefix = NULL WHERE id = p_id AND ip_prefix IS NOT NULL AND ip_enc IS NULL;
  ELSE
    RAISE EXCEPTION 'Okänd tabell' USING ERRCODE = '22023';
  END IF;
END $$;
REVOKE ALL ON FUNCTION log_seal_ip(text, bigint, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION log_seal_ip(text, bigint, bytea) TO trestad_app;

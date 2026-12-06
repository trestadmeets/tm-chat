-- Verifierar databasspärrarna i schema-utkast.sql.
-- Körs: psql -v ON_ERROR_STOP=0 -f schema-utkast.sql -f schema-test.sql
-- Varje block skriver ut OK eller FEL.
\set QUIET on
SET client_min_messages = warning;

CREATE TEMP TABLE resultat (test text, utfall text);
GRANT INSERT ON resultat TO trestad_app;

-- Testdata (finns bara i testdatabasen)
INSERT INTO users (id, username) VALUES
  ('00000000-0000-0000-0000-00000000000a','superadmin1'),
  ('00000000-0000-0000-0000-00000000000b','admin1'),
  ('00000000-0000-0000-0000-00000000000c','bas1');
INSERT INTO user_verifications (user_id) SELECT id FROM users;
INSERT INTO user_roles (user_id, role_id, granted_by) SELECT id, (SELECT id FROM roles WHERE key='bas'), NULL FROM users;
UPDATE user_verifications SET status='verifierad', changed_by='00000000-0000-0000-0000-00000000000b' WHERE user_id='00000000-0000-0000-0000-00000000000a';
UPDATE user_verifications SET status='verifierad', changed_by='00000000-0000-0000-0000-00000000000a' WHERE user_id='00000000-0000-0000-0000-00000000000b';
INSERT INTO user_roles (user_id, role_id, granted_by) VALUES
  ('00000000-0000-0000-0000-00000000000b',(SELECT id FROM roles WHERE key='administrator'),'00000000-0000-0000-0000-00000000000a');

CREATE FUNCTION pg_temp.forvanta_fel(namn text, sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE sql;
    INSERT INTO resultat VALUES (namn, 'FEL – gick igenom');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO resultat VALUES (namn, 'OK – stoppad: ' || SQLERRM);
  END;
END $$;

-- 1. BAS ger sig själv FÖRARE
SELECT pg_temp.forvanta_fel('1. Självtilldelning av FÖRARE',
 $$INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ('00000000-0000-0000-0000-00000000000c',(SELECT id FROM roles WHERE key='forare'),'00000000-0000-0000-0000-00000000000c')$$);

-- 2. Admin ger FÖRARE till overifierad användare
SELECT pg_temp.forvanta_fel('2. FÖRARE till ej verifierad',
 $$INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ('00000000-0000-0000-0000-00000000000c',(SELECT id FROM roles WHERE key='forare'),'00000000-0000-0000-0000-00000000000b')$$);

-- 3. Användare verifierar sig själv
SELECT pg_temp.forvanta_fel('3. Självverifiering',
 $$UPDATE user_verifications SET status='verifierad', changed_by='00000000-0000-0000-0000-00000000000c' WHERE user_id='00000000-0000-0000-0000-00000000000c'$$);

-- 4. Admin ger sig själv SUPERADMIN
SELECT pg_temp.forvanta_fel('4. Admin ger sig själv SUPERADMIN',
 $$INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ('00000000-0000-0000-0000-00000000000b',(SELECT id FROM roles WHERE key='superadmin'),'00000000-0000-0000-0000-00000000000b')$$);

-- 5. Användare lägger till sig själv i kvällslistan
INSERT INTO evenings (id, date, title, created_by) VALUES ('00000000-0000-0000-0000-0000000000e1', '2027-05-01','Testkväll','00000000-0000-0000-0000-00000000000b');
SELECT pg_temp.forvanta_fel('5. Självregistrering på kväll',
 $$INSERT INTO evening_participants (evening_id, user_id, part, added_by) VALUES ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-00000000000c','deltagare','00000000-0000-0000-0000-00000000000c')$$);

-- 6. BAS tas bort från aktivt konto
SELECT pg_temp.forvanta_fel('6. Återkalla BAS',
 $$UPDATE user_roles SET revoked_at=now(), revoked_by='00000000-0000-0000-0000-00000000000b' WHERE user_id='00000000-0000-0000-0000-00000000000c' AND role_id=(SELECT id FROM roles WHERE key='bas')$$);

-- 7. Radera rollhistorik
SELECT pg_temp.forvanta_fel('7. DELETE i user_roles', $$DELETE FROM user_roles$$);

-- 8–10. Revisionsloggen kan inte ändras
INSERT INTO audit_log (actor_id, action, target_user_id) VALUES ('00000000-0000-0000-0000-00000000000b','role.grant','00000000-0000-0000-0000-00000000000c');
INSERT INTO audit_log (actor_id, action, target_user_id) VALUES ('00000000-0000-0000-0000-00000000000b','role.revoke','00000000-0000-0000-0000-00000000000c');
SELECT pg_temp.forvanta_fel('8. UPDATE audit_log', $$UPDATE audit_log SET action='x'$$);
SELECT pg_temp.forvanta_fel('9. DELETE audit_log', $$DELETE FROM audit_log$$);
SELECT pg_temp.forvanta_fel('10. TRUNCATE audit_log', $$TRUNCATE audit_log$$);

-- 11. Hashkedja länkad
INSERT INTO resultat SELECT '11. Hashkedja länkad',
  CASE WHEN (SELECT prev_hash FROM audit_log ORDER BY id DESC LIMIT 1) = (SELECT hash FROM audit_log ORDER BY id ASC LIMIT 1)
       THEN 'OK – andra posten pekar på första' ELSE 'FEL' END;

-- 12. Kryptering kan inte stängas av för en kanal
SELECT pg_temp.forvanta_fel('12. Okrypterad kanal', $$INSERT INTO channels (kind, name, is_encrypted) VALUES ('kanal','x',false)$$);

-- 13. Applikationsrollen saknar rätt att ändra rolldefinitioner
SET ROLE trestad_app;
SELECT pg_temp.forvanta_fel('13. App ändrar rolldefinition', $$UPDATE roles SET requires_verification=false WHERE key='forare'$$);
SELECT pg_temp.forvanta_fel('14. App raderar revisionslogg (behörighet)', $$DELETE FROM audit_log$$);
RESET ROLE;

-- 15. Positivt fall: verifierad person får FÖRARE av admin, och sedan KVÄLLSLISTA separat
UPDATE user_verifications SET status='verifierad', changed_by='00000000-0000-0000-0000-00000000000b' WHERE user_id='00000000-0000-0000-0000-00000000000c';
INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ('00000000-0000-0000-0000-00000000000c',(SELECT id FROM roles WHERE key='forare'),'00000000-0000-0000-0000-00000000000b');
INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ('00000000-0000-0000-0000-00000000000c',(SELECT id FROM roles WHERE key='kvallslista'),'00000000-0000-0000-0000-00000000000b');
-- ta bort KVÄLLSLISTA, FÖRARE ska vara kvar
UPDATE user_roles SET revoked_at=now(), revoked_by='00000000-0000-0000-0000-00000000000b'
  WHERE user_id='00000000-0000-0000-0000-00000000000c' AND role_id=(SELECT id FROM roles WHERE key='kvallslista');
INSERT INTO resultat SELECT '15. Separat tilldelning/återkallning',
  CASE WHEN (SELECT string_agg(r.key, ',' ORDER BY r.key) FROM user_roles ur JOIN roles r ON r.id=ur.role_id
             WHERE ur.user_id='00000000-0000-0000-0000-00000000000c' AND ur.revoked_at IS NULL) = 'bas,forare'
       THEN 'OK – aktiva roller: bas,forare' ELSE 'FEL' END;

\set QUIET off
SELECT * FROM resultat;

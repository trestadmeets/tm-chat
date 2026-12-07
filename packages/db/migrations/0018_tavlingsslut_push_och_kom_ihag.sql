-- 1. Tävlingens info går aldrig till förarna. Det enda valet är publiken (KVÄLLSLISTA och
--    SÄSONGSLISTA). Kolumnen info_to_drivers tas bort.
-- 2. När en tävling avslutas försvinner åtkomsten för alla utom administratörerna: de som anmält sig
--    och betalat, och publiken. Kanalen finns kvar för administratörerna, med historiken.
-- 3. "Kom ihåg mig": sessioner som ska överleva att webbläsaren stängs.
-- 4. Pushnotiser: prenumerationer per inloggning, och inställningar per person.

-- ─────────── Tävlingskanalen ───────────
CREATE OR REPLACE FUNCTION competition_channel_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_channel uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO channels (kind, category_id, name, description, competition_id, created_by)
    SELECT 'kanal', id, NEW.name, 'Information om tävlingen. Endast administratörer skriver.', NEW.id, NEW.created_by
    FROM channel_categories WHERE name = 'TÄVLINGAR'
    RETURNING id INTO v_channel;
  ELSE
    UPDATE channels SET name = NEW.name WHERE competition_id = NEW.id AND name <> NEW.name;
    SELECT id INTO v_channel FROM channels WHERE competition_id = NEW.id;
    IF NEW.info_to_public = OLD.info_to_public AND NEW.status = OLD.status THEN
      RETURN NEW;
    END IF;
  END IF;

  DELETE FROM channel_role_access WHERE channel_id = v_channel;
  INSERT INTO channel_role_access (channel_id, role_id, can_view, can_read, can_write, can_moderate)
  SELECT v_channel, r.id, true, true, r.key IN ('administrator', 'superadmin'), r.key IN ('administrator', 'superadmin')
  FROM roles r
  WHERE r.key IN ('administrator', 'superadmin')
     OR (NEW.info_to_public AND NEW.status <> 'avslutad' AND r.key IN ('kvallslista', 'sasongslista'));
  RETURN NEW;
END $$;

ALTER TABLE competitions DROP COLUMN info_to_drivers;

-- Rollåtkomsten räknas om för alla tävlingar: ingen förarroll, och avslutade bara för administratörer.
DELETE FROM channel_role_access a USING channels c, competitions t, roles r
WHERE a.channel_id = c.id AND c.competition_id = t.id AND a.role_id = r.id
  AND r.key NOT IN ('administrator', 'superadmin')
  AND (r.key = 'forare' OR t.status = 'avslutad' OR NOT t.info_to_public);

-- Som förut, men en avslutad tävling ger inte längre deltagarna läsrätt.
CREATE OR REPLACE FUNCTION user_channel_access(p_user uuid)
RETURNS TABLE (channel_id uuid, can_view boolean, can_read boolean, can_write boolean, can_moderate boolean)
LANGUAGE sql STABLE AS $$
  WITH active AS (SELECT 1 WHERE user_is_verified(p_user)),
  er AS (SELECT role_id FROM effective_roles(p_user)),
  role_acc AS (
    SELECT x.channel_id, bool_or(x.v) v, bool_or(x.r) r, bool_or(x.w) w, bool_or(x.m) m FROM (
      SELECT a.channel_id, a.can_view v, a.can_read r, a.can_write w, a.can_moderate m
      FROM channel_role_access a WHERE a.role_id IN (SELECT role_id FROM er)
      UNION ALL
      SELECT ch.id, true, true, false, false
      FROM channels ch
      JOIN competitions t ON t.id = ch.competition_id AND t.status <> 'avslutad'
      JOIN competition_entries e ON e.competition_id = ch.competition_id
      WHERE e.user_id = p_user AND e.status = 'betald'
    ) x GROUP BY x.channel_id
  ),
  staff AS (SELECT user_is_staff(p_user) AS ok)
  SELECT c.id,
         true,
         coalesce(ua.can_read, ra.r, false),
         coalesce(ua.can_write, ra.w, false) AND coalesce(ua.can_read, ra.r, false) AND NOT c.is_locked,
         coalesce(ra.m, false) AND coalesce(ua.can_read, ra.r, false)
  FROM channels c
  CROSS JOIN active
  CROSS JOIN staff
  LEFT JOIN role_acc ra ON ra.channel_id = c.id
  LEFT JOIN channel_user_access ua ON ua.channel_id = c.id AND ua.user_id = p_user
  WHERE c.kind = 'kanal' AND NOT c.is_archived
    AND (c.closed_at IS NULL OR staff.ok)
    AND coalesce(ua.effect, '') <> 'deny'
    AND (ua.effect = 'allow' OR coalesce(ra.v, false))
$$;

-- ─────────── Kom ihåg mig ───────────
-- Med "kom ihåg mig" förlängs sessionen när den används (30 dagar). Utan gäller den i 12 timmar,
-- och kakan försvinner när webbläsaren stängs. Befintliga sessioner räknas som ihågkomna.
ALTER TABLE sessions ADD COLUMN remember boolean NOT NULL DEFAULT true;

-- ─────────── Pushnotiser ───────────
-- En prenumeration hör till en inloggning (session). Loggar man ut, eller återkallas sessionen,
-- skickas inga fler notiser till den enheten.
CREATE TABLE push_subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  session_id      uuid NOT NULL REFERENCES sessions(id),
  endpoint        text NOT NULL UNIQUE CHECK (endpoint LIKE 'https://%' AND length(endpoint) <= 1024),
  p256dh          text NOT NULL CHECK (length(p256dh) BETWEEN 40 AND 200),
  auth            text NOT NULL CHECK (length(auth) BETWEEN 10 AND 100),
  device          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  failures        int NOT NULL DEFAULT 0
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

-- Vad personen vill få notiser om. Saknas en rad gäller standardvärdena.
CREATE TABLE notification_settings (
  user_id     uuid PRIMARY KEY REFERENCES users(id),
  platser     boolean NOT NULL DEFAULT true,   -- en plats släpps (bara de som får se den)
  polis       boolean NOT NULL DEFAULT true,   -- POLIS-larm
  tavling     boolean NOT NULL DEFAULT true,   -- betalning godkänd/nekad, lottning, tävlingen avslutad
  dm          boolean NOT NULL DEFAULT true,   -- direktmeddelanden och meddelandeförfrågningar
  grupper     boolean NOT NULL DEFAULT true,   -- meddelanden i grupper man är med i
  infokanaler boolean NOT NULL DEFAULT true,   -- meddelanden i Förarlista, Kvällslista, Säsongslista, tävlingskanaler
  kanaler     boolean NOT NULL DEFAULT false,  -- meddelanden i allmänna kanaler
  updated_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON push_subscriptions TO trestad_app;
GRANT SELECT, INSERT, UPDATE ON notification_settings TO trestad_app;

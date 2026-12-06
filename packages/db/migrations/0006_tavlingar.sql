-- Tävlingar: administratörer öppnar ett event med buy-in och serviceavgift. Förare anmäler sig med bil
-- och får en plats reserverad i fem minuter. Crew skannar förarens QR-kod och godkänner eller nekar betalningen.
-- Prispotten räknas fram ur godkända betalningar och lagras aldrig, så den kan inte bli fel.

-- Behörigheter (finns redan i grunddata på en ny databas).
INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('competition.view', 'Se tävlingar', 'tavling', 80, true),
  ('competition.join', 'Anmäla sig till tävlingar', 'tavling', 80, true),
  ('competition.manage', 'Skapa och ändra tävlingar', 'tavling', 100, true),
  ('competition.payments', 'Godkänna och neka betalningar', 'tavling', 100, true)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM (VALUES
  ('forare', 'competition.view'), ('forare', 'competition.join'),
  ('administrator', 'competition.view'), ('administrator', 'competition.manage'), ('administrator', 'competition.payments'),
  ('superadmin', 'competition.view'), ('superadmin', 'competition.manage'), ('superadmin', 'competition.payments')
) AS v(role_key, perm_key) JOIN roles r ON r.key = v.role_key JOIN permissions p ON p.key = v.perm_key
ON CONFLICT DO NOTHING;

CREATE TABLE competitions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 80),
  description     text CHECK (length(description) <= 2000),
  buy_in_ore      integer NOT NULL CHECK (buy_in_ore > 0 AND buy_in_ore <= 100000000),
  -- Serviceavgift i hundradels procent: 1000 = 10 %. Högst 50 %.
  service_fee_bp  integer NOT NULL DEFAULT 0 CHECK (service_fee_bp BETWEEN 0 AND 5000),
  max_entries     integer CHECK (max_entries IS NULL OR max_entries BETWEEN 1 AND 10000),
  status          text NOT NULL DEFAULT 'oppen' CHECK (status IN ('oppen', 'stangd', 'avslutad')),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE competition_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id  uuid NOT NULL REFERENCES competitions(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  car_make        text NOT NULL CHECK (length(btrim(car_make)) BETWEEN 1 AND 40),
  car_model       text NOT NULL CHECK (length(btrim(car_model)) BETWEEN 1 AND 40),
  -- Registreringsnumret är krypterat i vila (AES-256-GCM i API:t).
  reg_plate_enc   bytea NOT NULL,
  status          text NOT NULL DEFAULT 'reserverad' CHECK (status IN ('reserverad', 'betald', 'nekad', 'utgangen', 'avbokad')),
  reserved_until  timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  -- Buy-in vid anmälan, så att en senare ändring av eventet inte ändrar vad någon redan betalat.
  buy_in_ore      integer NOT NULL,
  decided_by      uuid REFERENCES users(id),
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('betald', 'nekad')) = (decided_by IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> user_id)
);
-- En person har högst en aktiv plats (reserverad eller betald) per tävling.
CREATE UNIQUE INDEX competition_entries_one_active ON competition_entries (competition_id, user_id)
  WHERE status IN ('reserverad', 'betald');
CREATE INDEX competition_entries_comp ON competition_entries (competition_id, status);

-- Platser som räknas: betalda, och reservationer som inte har gått ut.
CREATE FUNCTION competition_taken(p_comp uuid) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::int FROM competition_entries
  WHERE competition_id = p_comp AND (status = 'betald' OR (status = 'reserverad' AND reserved_until > now()))
$$;

CREATE FUNCTION competition_entry_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c competitions%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Låser eventet så att två anmälningar samtidigt inte kan ta samma sista plats.
    SELECT * INTO c FROM competitions WHERE id = NEW.competition_id FOR UPDATE;
    IF c.status <> 'oppen' THEN
      RAISE EXCEPTION 'Anmälan är stängd' USING ERRCODE = '23514';
    END IF;
    IF NOT user_is_verified(NEW.user_id)
       OR NOT EXISTS (SELECT 1 FROM effective_roles(NEW.user_id) WHERE key = 'forare') THEN
      RAISE EXCEPTION 'Bara verifierade förare kan anmäla sig' USING ERRCODE = '42501';
    END IF;
    IF NEW.status <> 'reserverad' OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'En anmälan börjar alltid som reservation' USING ERRCODE = '42501';
    END IF;
    -- Reservationen är alltid fem minuter, oavsett vad som skickas in.
    NEW.reserved_until := now() + interval '5 minutes';
    NEW.created_at := now();
    NEW.buy_in_ore := c.buy_in_ore;
    -- Personens egna gamla reservationer som gått ut räknas inte.
    UPDATE competition_entries SET status = 'utgangen'
      WHERE competition_id = NEW.competition_id AND user_id = NEW.user_id AND status = 'reserverad' AND reserved_until <= now();
    IF c.max_entries IS NOT NULL AND competition_taken(NEW.competition_id) >= c.max_entries THEN
      RAISE EXCEPTION 'Alla platser är tagna' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: bara tillåtna övergångar, och uppgifterna om bilen och beloppet ändras inte.
  IF NEW.competition_id <> OLD.competition_id OR NEW.user_id <> OLD.user_id OR NEW.buy_in_ore <> OLD.buy_in_ore
     OR NEW.reserved_until <> OLD.reserved_until OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Anmälan kan inte skrivas om' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'reserverad' THEN
    RAISE EXCEPTION 'Anmälan är redan avgjord' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IN ('betald', 'nekad') THEN
    IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.user_id THEN
      RAISE EXCEPTION 'Ingen kan godkänna sin egen betalning' USING ERRCODE = '42501';
    END IF;
    NEW.decided_at := now();
  END IF;
  IF NEW.status = 'betald' AND OLD.reserved_until <= now() THEN
    RAISE EXCEPTION 'Reservationen har gått ut' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'utgangen' AND OLD.reserved_until > now() THEN
    RAISE EXCEPTION 'Reservationen har inte gått ut än' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER competition_entry_rules BEFORE INSERT OR UPDATE ON competition_entries
  FOR EACH ROW EXECUTE FUNCTION competition_entry_rules();

-- Buy-in kan inte ändras när någon redan har betalat.
CREATE FUNCTION competition_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.buy_in_ore <> OLD.buy_in_ore AND EXISTS (SELECT 1 FROM competition_entries WHERE competition_id = OLD.id AND status = 'betald') THEN
    RAISE EXCEPTION 'Buy-in kan inte ändras när någon har betalat' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Kan inte skrivas om' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER competition_rules BEFORE UPDATE ON competitions FOR EACH ROW EXECUTE FUNCTION competition_rules();

-- Statistik: pengar räknas bara på godkända betalningar.
CREATE FUNCTION competition_stats(p_comp uuid)
RETURNS TABLE (paid integer, reserved integer, denied integer, expired integer, gross_ore bigint, fee_ore bigint, pot_ore bigint)
LANGUAGE sql STABLE AS $$
  WITH e AS (SELECT * FROM competition_entries WHERE competition_id = p_comp),
  c AS (SELECT service_fee_bp FROM competitions WHERE id = p_comp),
  g AS (SELECT coalesce(sum(buy_in_ore) FILTER (WHERE status = 'betald'), 0)::bigint AS gross FROM e)
  SELECT
    (SELECT count(*) FROM e WHERE status = 'betald')::int,
    (SELECT count(*) FROM e WHERE status = 'reserverad' AND reserved_until > now())::int,
    (SELECT count(*) FROM e WHERE status = 'nekad')::int,
    (SELECT count(*) FROM e WHERE status = 'utgangen' OR (status = 'reserverad' AND reserved_until <= now()))::int,
    g.gross,
    -- Avgiften avrundas nedåt till hela kronor; resten går till potten.
    (g.gross * c.service_fee_bp / 10000 / 100 * 100)::bigint,
    (g.gross - g.gross * c.service_fee_bp / 10000 / 100 * 100)::bigint
  FROM g, c
$$;

GRANT SELECT, INSERT, UPDATE ON competitions, competition_entries TO trestad_app;
GRANT EXECUTE ON FUNCTION competition_taken(uuid), competition_stats(uuid) TO trestad_app;

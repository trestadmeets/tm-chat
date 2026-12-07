-- Alla medlemmar syns under ett alias (kolumnen display_name), aldrig sitt riktiga namn.
-- Aliaset är unikt i hela plattformen, så att årets leaderboard går att lita på.
-- Tävlingarna använder kontots alias i stället för ett eget alias per tävling.

-- Om två konton redan har samma namn får det senast skapade ett nummer på slutet.
WITH d AS (
  SELECT p.user_id, row_number() OVER (PARTITION BY lower(btrim(p.display_name)) ORDER BY u.created_at, u.id) AS n
  FROM user_profiles p JOIN users u ON u.id = p.user_id
)
UPDATE user_profiles p SET display_name = left(btrim(p.display_name), 58) || ' ' || d.n
FROM d WHERE d.user_id = p.user_id AND d.n > 1;

CREATE UNIQUE INDEX user_profiles_alias_unique ON user_profiles (lower(btrim(display_name)));

-- Anmälan: aliaset sätts av databasen från kontot (sparas som det var vid anmälan).
DROP INDEX competition_entries_alias;
ALTER TABLE competition_entries DROP CONSTRAINT competition_entries_alias_check;
ALTER TABLE competition_entries ADD CONSTRAINT competition_entries_alias_check CHECK (length(alias) BETWEEN 1 AND 64);
ALTER TABLE competition_entries ALTER COLUMN alias SET DEFAULT '';

CREATE OR REPLACE FUNCTION competition_entry_rules() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- Föraren syns under sitt alias, oavsett vad som skickas in.
    SELECT display_name INTO NEW.alias FROM user_profiles WHERE user_id = NEW.user_id;
    -- Reservationen är alltid fem minuter, oavsett vad som skickas in.
    NEW.reserved_until := now() + interval '5 minutes';
    NEW.created_at := now();
    NEW.buy_in_ore := c.buy_in_ore;
    -- Reservationer som gått ut räknas inte.
    UPDATE competition_entries SET status = 'utgangen'
      WHERE competition_id = NEW.competition_id AND status = 'reserverad' AND reserved_until <= now();
    IF c.max_entries IS NOT NULL AND competition_taken(NEW.competition_id) >= c.max_entries THEN
      RAISE EXCEPTION 'Alla platser är tagna' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: bara tillåtna övergångar, och uppgifterna om föraren, bilen och beloppet ändras inte.
  IF NEW.competition_id <> OLD.competition_id OR NEW.user_id <> OLD.user_id OR NEW.buy_in_ore <> OLD.buy_in_ore
     OR NEW.reserved_until <> OLD.reserved_until OR NEW.created_at <> OLD.created_at OR NEW.alias <> OLD.alias
     OR NEW.car_make <> OLD.car_make OR NEW.car_model <> OLD.car_model OR NEW.reg_plate_enc <> OLD.reg_plate_enc THEN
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

DROP FUNCTION alias_reveals_identity(uuid, text);

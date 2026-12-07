-- Tävlingar, del 2: förare anmäler sig med ett alias (aldrig sitt namn), admin väljer mellan
-- utslagsträd och lottade par, och crew för in resultat. Leaderboarden räknas fram ur heaten.

INSERT INTO permissions (key, label, category, grant_rank, requires_verification) VALUES
  ('competition.results', 'Föra in resultat i tävlingar', 'tavling', 100, true)
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.key IN ('administrator', 'superadmin') AND p.key = 'competition.results'
ON CONFLICT DO NOTHING;

-- ─────────── Format ───────────
ALTER TABLE competitions ADD COLUMN format text NOT NULL DEFAULT 'utslag' CHECK (format IN ('utslag', 'lottning'));

-- ─────────── Alias ───────────
ALTER TABLE competition_entries ADD COLUMN alias text;
UPDATE competition_entries SET alias = 'Förare ' || substr(id::text, 1, 4) WHERE alias IS NULL;
ALTER TABLE competition_entries ALTER COLUMN alias SET NOT NULL;
ALTER TABLE competition_entries ADD CONSTRAINT competition_entries_alias_check
  CHECK (length(btrim(alias)) BETWEEN 2 AND 24 AND alias !~ '[@<>]');
-- Ett alias används av högst en aktiv förare per tävling.
CREATE UNIQUE INDEX competition_entries_alias ON competition_entries (competition_id, lower(btrim(alias)))
  WHERE status IN ('reserverad', 'betald');

-- Sant om aliaset avslöjar personens namn eller användarnamn (helt namn eller någon del av det).
CREATE FUNCTION alias_reveals_identity(p_user uuid, p_alias text) RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH a AS (SELECT lower(regexp_replace(btrim(p_alias), '\s+', ' ', 'g')) AS v),
  ident AS (
    SELECT lower(u.username) AS v FROM users u WHERE u.id = p_user
    UNION ALL SELECT lower(btrim(p.display_name)) FROM user_profiles p WHERE p.user_id = p_user
    UNION ALL SELECT lower(part) FROM user_profiles p, regexp_split_to_table(btrim(p.display_name), '\s+') AS part
      WHERE p.user_id = p_user AND length(part) >= 2
  )
  SELECT EXISTS (SELECT 1 FROM a, ident WHERE a.v = ident.v OR replace(a.v, ' ', '') = replace(ident.v, ' ', ''))
$$;

CREATE OR REPLACE FUNCTION competition_entry_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c competitions%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Låser eventet så att två anmälningar samtidigt inte kan ta samma sista plats eller samma alias.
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
    NEW.alias := regexp_replace(btrim(NEW.alias), '\s+', ' ', 'g');
    IF alias_reveals_identity(NEW.user_id, NEW.alias) THEN
      RAISE EXCEPTION 'Välj ett alias som inte är ditt namn eller användarnamn' USING ERRCODE = '23514';
    END IF;
    -- Reservationen är alltid fem minuter, oavsett vad som skickas in.
    NEW.reserved_until := now() + interval '5 minutes';
    NEW.created_at := now();
    NEW.buy_in_ore := c.buy_in_ore;
    -- Reservationer som gått ut räknas inte och håller inte kvar sitt alias.
    UPDATE competition_entries SET status = 'utgangen'
      WHERE competition_id = NEW.competition_id AND status = 'reserverad' AND reserved_until <= now();
    IF EXISTS (SELECT 1 FROM competition_entries WHERE competition_id = NEW.competition_id
               AND status IN ('reserverad', 'betald') AND lower(alias) = lower(NEW.alias)) THEN
      RAISE EXCEPTION 'Aliaset är redan taget i den här tävlingen' USING ERRCODE = '23514';
    END IF;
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

-- ─────────── Heat ───────────
-- Utslagsträd: alla omgångar skapas vid lottningen; vinnaren flyttas till nästa omgång.
-- Lottade par: en omgång i taget. En frirond (bye) har bara förare A och vinns automatiskt.
CREATE TABLE competition_matches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id  uuid NOT NULL REFERENCES competitions(id),
  round           integer NOT NULL CHECK (round BETWEEN 1 AND 100),
  position        integer NOT NULL CHECK (position BETWEEN 0 AND 10000),
  entry_a         uuid REFERENCES competition_entries(id),
  entry_b         uuid REFERENCES competition_entries(id),
  is_bye          boolean NOT NULL DEFAULT false,
  winner          text CHECK (winner IN ('a', 'b')),
  score_a         numeric(10, 3) CHECK (score_a BETWEEN -1000000 AND 1000000),
  score_b         numeric(10, 3) CHECK (score_b BETWEEN -1000000 AND 1000000),
  recorded_by     uuid REFERENCES users(id),
  recorded_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (competition_id, round, position),
  CHECK (entry_a IS NULL OR entry_b IS NULL OR entry_a <> entry_b),
  CHECK (winner IS NULL OR (winner = 'a' AND entry_a IS NOT NULL) OR (winner = 'b' AND entry_b IS NOT NULL)),
  CHECK (NOT is_bye OR (entry_b IS NULL AND winner = 'a' AND recorded_by IS NULL))
);
CREATE INDEX competition_matches_comp ON competition_matches (competition_id, round);

CREATE FUNCTION competition_match_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c competitions%ROWTYPE;
  r competition_matches%ROWTYPE;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT * INTO c FROM competitions WHERE id = r.competition_id;
  -- Heat finns bara när anmälan är stängd, och en avslutad tävling är låst.
  IF c.status <> 'stangd' THEN
    RAISE EXCEPTION '%', CASE WHEN c.status = 'avslutad' THEN 'Tävlingen är avslutad och kan inte ändras'
      ELSE 'Stäng anmälan innan heaten lottas' END USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.winner IS NOT NULL AND NOT OLD.is_bye THEN
      RAISE EXCEPTION 'Heat med resultat kan inte tas bort' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND (NEW.competition_id <> OLD.competition_id OR NEW.round <> OLD.round
      OR NEW.position <> OLD.position OR NEW.is_bye <> OLD.is_bye OR NEW.created_at <> OLD.created_at) THEN
    RAISE EXCEPTION 'Heatet kan inte skrivas om' USING ERRCODE = '42501';
  END IF;

  -- Bara betalda förare i samma tävling kan köra.
  IF EXISTS (SELECT 1 FROM competition_entries e WHERE e.id IN (NEW.entry_a, NEW.entry_b)
             AND (e.competition_id <> NEW.competition_id OR e.status <> 'betald')) THEN
    RAISE EXCEPTION 'Bara betalda förare i tävlingen kan köra' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Förarna i ett avgjort heat byts inte ut.
    IF OLD.winner IS NOT NULL AND (NEW.entry_a IS DISTINCT FROM OLD.entry_a OR NEW.entry_b IS DISTINCT FROM OLD.entry_b) THEN
      RAISE EXCEPTION 'Heatet är redan avgjort' USING ERRCODE = '23514';
    END IF;
    -- Ett resultat som redan har förts vidare i utslagsträdet kan inte ändras.
    IF OLD.winner IS NOT NULL AND NEW.winner IS DISTINCT FROM OLD.winner AND c.format = 'utslag'
       AND EXISTS (SELECT 1 FROM competition_matches m WHERE m.competition_id = NEW.competition_id
                   AND m.round = NEW.round + 1 AND m.position = NEW.position / 2 AND m.winner IS NOT NULL) THEN
      RAISE EXCEPTION 'Nästa heat är redan avgjort. Ändra det först.' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Varje gång ett resultat förs in, ändras eller tas bort gäller samma regler.
  IF NOT NEW.is_bye AND (
       (TG_OP = 'INSERT' AND (NEW.winner IS NOT NULL OR NEW.score_a IS NOT NULL OR NEW.score_b IS NOT NULL))
    OR (TG_OP = 'UPDATE' AND (NEW.winner IS DISTINCT FROM OLD.winner OR NEW.score_a IS DISTINCT FROM OLD.score_a
                              OR NEW.score_b IS DISTINCT FROM OLD.score_b))) THEN
    IF (NEW.winner IS NOT NULL OR NEW.score_a IS NOT NULL OR NEW.score_b IS NOT NULL)
       AND (NEW.entry_a IS NULL OR NEW.entry_b IS NULL) THEN
      RAISE EXCEPTION 'Heatet har inte två förare än' USING ERRCODE = '23514';
    END IF;
    -- Ingen för in resultat i ett heat där den själv kör.
    IF NEW.recorded_by IS NULL OR EXISTS (SELECT 1 FROM competition_entries e
         WHERE e.id IN (NEW.entry_a, NEW.entry_b) AND e.user_id = NEW.recorded_by) THEN
      RAISE EXCEPTION 'Du kan inte föra in resultat i ett heat där du själv kör' USING ERRCODE = '42501';
    END IF;
    NEW.recorded_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER competition_match_rules BEFORE INSERT OR UPDATE OR DELETE ON competition_matches
  FOR EACH ROW EXECUTE FUNCTION competition_match_rules();

-- Formatet och anmälan låses när heaten är lottade.
CREATE OR REPLACE FUNCTION competition_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  drawn boolean := EXISTS (SELECT 1 FROM competition_matches WHERE competition_id = OLD.id);
BEGIN
  IF NEW.buy_in_ore <> OLD.buy_in_ore AND EXISTS (SELECT 1 FROM competition_entries WHERE competition_id = OLD.id AND status = 'betald') THEN
    RAISE EXCEPTION 'Buy-in kan inte ändras när någon har betalat' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Kan inte skrivas om' USING ERRCODE = '42501';
  END IF;
  IF drawn AND NEW.format <> OLD.format THEN
    RAISE EXCEPTION 'Formatet kan inte ändras efter lottningen' USING ERRCODE = '23514';
  END IF;
  IF drawn AND NEW.status = 'oppen' AND OLD.status <> 'oppen' THEN
    RAISE EXCEPTION 'Anmälan kan inte öppnas igen efter lottningen' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON competition_matches TO trestad_app;
GRANT EXECUTE ON FUNCTION alias_reveals_identity(uuid, text) TO trestad_app;

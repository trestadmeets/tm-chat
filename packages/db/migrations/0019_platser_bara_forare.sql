-- Platsutskick som bara förarna får. Publiken (Kvällslista, Säsongslista) får aldrig se dem, inte
-- heller senare, och ser inte ens att en ny plats har släppts. Bara från race hubben, aldrig från en
-- tävling. Valet kan inte ändras efteråt.

ALTER TABLE race_releases ADD COLUMN drivers_only boolean NOT NULL DEFAULT false;
ALTER TABLE race_releases ADD CONSTRAINT race_releases_drivers_only_hub CHECK (NOT drivers_only OR competition_id IS NULL);

CREATE FUNCTION race_release_drivers_only_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.drivers_only IS DISTINCT FROM OLD.drivers_only THEN
    RAISE EXCEPTION 'Ett utskick för bara förare kan inte ändras' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER race_release_drivers_only_immutable BEFORE UPDATE OF drivers_only ON race_releases
  FOR EACH ROW EXECUTE FUNCTION race_release_drivers_only_immutable();

-- Platsutskick från en tävling. Administratören släpper en plats från eventet, och den visas bara
-- i tävlingens infokanal: för betalda förare direkt, och för förare och publik bara om eventet
-- har kryssat i dem. Utskick från race hubben (utan tävling) visas som förut i Förarlista,
-- Kvällslista och Säsongslista, och utskick från en tävling visas aldrig där.

ALTER TABLE race_releases ADD COLUMN competition_id uuid REFERENCES competitions(id);
CREATE INDEX race_releases_competition ON race_releases (competition_id, created_at DESC) WHERE competition_id IS NOT NULL;

-- Ett utskick byter aldrig tävling (eller går från race hubben till en tävling).
CREATE FUNCTION race_release_competition_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.competition_id IS DISTINCT FROM OLD.competition_id THEN
    RAISE EXCEPTION 'Ett utskick kan inte flyttas till en annan tävling' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER race_release_competition_immutable BEFORE UPDATE OF competition_id ON race_releases
  FOR EACH ROW EXECUTE FUNCTION race_release_competition_immutable();


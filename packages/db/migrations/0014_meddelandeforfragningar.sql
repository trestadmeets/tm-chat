-- Meddelandeförfrågningar: ett nytt direktmeddelande är en förfrågan tills mottagaren godkänner det.
-- Mottagaren ser det som skrivits och kan godkänna (samtalet fortsätter) eller avböja (samtalet
-- försvinner för båda). Grupper skapas bara av administratörer och är inga förfrågningar.

ALTER TABLE conversation_members ADD COLUMN accepted_at timestamptz DEFAULT now();
-- Alla befintliga medlemskap är redan godkända.
UPDATE conversation_members SET accepted_at = added_at WHERE accepted_at IS NULL;

CREATE OR REPLACE FUNCTION conversation_accept_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_kind text;
BEGIN
  SELECT kind INTO v_kind FROM channels WHERE id = NEW.channel_id;
  IF TG_OP = 'INSERT' THEN
    -- Bara mottagaren av ett nytt direktmeddelande kan vara obekräftad; den som startar samtalet,
    -- och alla i grupper, är det aldrig.
    IF NEW.accepted_at IS NULL AND (v_kind <> 'dm' OR NEW.added_by IS NOT DISTINCT FROM NEW.user_id) THEN
      RAISE EXCEPTION 'Bara mottagaren av ett direktmeddelande kan ha en obesvarad förfrågan' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at THEN
    -- Ett godkännande kan inte tas tillbaka eller flyttas.
    RAISE EXCEPTION 'Förfrågan är redan godkänd' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER conversation_accept_rules BEFORE INSERT OR UPDATE ON conversation_members
  FOR EACH ROW EXECUTE FUNCTION conversation_accept_rules();

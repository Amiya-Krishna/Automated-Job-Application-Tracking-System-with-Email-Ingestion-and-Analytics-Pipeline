-- Forward-only repair for databases where the role-based visibility migration
-- has already been applied. Keep the database trigger's irreversible transition
-- guard ahead of the owner-change guard for deterministic isolation errors.
CREATE OR REPLACE FUNCTION enforce_job_scope() RETURNS trigger AS $$
BEGIN
  IF NEW.visibility NOT IN ('GLOBAL', 'PRIVATE') THEN
    RAISE EXCEPTION 'jobs.visibility must be GLOBAL or PRIVATE' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by_role NOT IN ('ADMIN', 'USER') THEN
    RAISE EXCEPTION 'jobs.created_by_role must be ADMIN or USER' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by_role = 'USER' AND NEW.visibility <> 'PRIVATE' THEN
    RAISE EXCEPTION 'user-created jobs must have PRIVATE visibility' USING ERRCODE = '23514';
  END IF;
  IF NEW.visibility = 'PRIVATE' AND NEW.owner_user_id IS NULL THEN
    RAISE EXCEPTION 'PRIVATE jobs must have an owner_user_id' USING ERRCODE = '23514';
  END IF;
  IF NEW.visibility = 'GLOBAL' AND (NEW.owner_user_id IS NOT NULL OR NEW.created_by_role <> 'ADMIN') THEN
    RAISE EXCEPTION 'GLOBAL jobs must be ADMIN-created and have owner_user_id IS NULL' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.visibility = 'PRIVATE' AND NEW.visibility = 'GLOBAL' THEN
    RAISE EXCEPTION 'a private job cannot become global' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id AND OLD.owner_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'a private job cannot change owner' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

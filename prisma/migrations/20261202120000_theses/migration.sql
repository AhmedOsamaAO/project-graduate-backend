ALTER TYPE history_record_type ADD VALUE 'THESIS';
ALTER TYPE history_action ADD VALUE 'WITHDRAWN';
CREATE TYPE supervisor_role AS ENUM ('MAIN', 'CO_SUPERVISOR');

CREATE TABLE thesis (
  id SERIAL PRIMARY KEY,
  enrollment_id INTEGER NOT NULL REFERENCES student_enrollment(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  title_ar VARCHAR(500) NOT NULL CHECK (length(btrim(title_ar)) > 0),
  title_en VARCHAR(500) NOT NULL CHECK (length(btrim(title_en)) > 0),
  registration_date DATE NOT NULL,
  withdrawn_at TIMESTAMPTZ(3),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(3) NOT NULL
);

CREATE FUNCTION enforce_thesis_immutable_owner() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.enrollment_id IS DISTINCT FROM OLD.enrollment_id THEN
    RAISE EXCEPTION 'thesis.enrollment_id is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER thesis_immutable_owner BEFORE UPDATE OF enrollment_id ON thesis
FOR EACH ROW EXECUTE FUNCTION enforce_thesis_immutable_owner();

CREATE TABLE thesis_supervisor (
  thesis_id INTEGER NOT NULL REFERENCES thesis(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  supervisor_id INTEGER NOT NULL REFERENCES supervisor(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  role supervisor_role NOT NULL,
  PRIMARY KEY (thesis_id, supervisor_id)
);

CREATE UNIQUE INDEX thesis_one_non_withdrawn_per_enrollment_idx ON thesis(enrollment_id) WHERE withdrawn_at IS NULL;
CREATE UNIQUE INDEX thesis_supervisor_one_main_idx ON thesis_supervisor(thesis_id) WHERE role = 'MAIN';
CREATE INDEX thesis_enrollment_id_withdrawn_at_id_idx ON thesis(enrollment_id, withdrawn_at, id);
CREATE INDEX thesis_supervisor_supervisor_id_idx ON thesis_supervisor(supervisor_id);

REVOKE ALL ON thesis, thesis_supervisor FROM PUBLIC, graduate_runtime;
GRANT SELECT, INSERT, UPDATE ON thesis TO graduate_runtime;
GRANT SELECT, INSERT, DELETE ON thesis_supervisor TO graduate_runtime;
REVOKE ALL ON SEQUENCE thesis_id_seq FROM PUBLIC, graduate_runtime;
GRANT USAGE, SELECT ON SEQUENCE thesis_id_seq TO graduate_runtime;

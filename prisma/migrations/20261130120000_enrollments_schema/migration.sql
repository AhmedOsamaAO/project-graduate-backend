ALTER TYPE "history_record_type" ADD VALUE 'STUDENT_ENROLLMENT';

ALTER TYPE "history_action" ADD VALUE 'STATUS_CHANGED';

CREATE TYPE "enrollment_type" AS ENUM ('MASTER', 'PHD', 'PROFESSIONAL');

CREATE TYPE "enrollment_status" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELLED');

CREATE TABLE "student_enrollment" (
  "id" SERIAL PRIMARY KEY,
  "student_id" INTEGER NOT NULL REFERENCES student(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "enrollment_type" enrollment_type NOT NULL,
  "department_id" INTEGER NOT NULL REFERENCES department(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "qualifying_qualification_id" INTEGER NOT NULL,
  "official_number" VARCHAR(100) NOT NULL,
  "enrollment_date" DATE NOT NULL,
  "status" enrollment_status NOT NULL DEFAULT 'ACTIVE',
  "completion_date" DATE,
  "cancellation_date" DATE,
  "cancellation_reason" VARCHAR(500),
  "academic_supervisor_id" INTEGER REFERENCES supervisor(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "version" INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT student_enrollment_qualifying_qualification_fkey
    FOREIGN KEY (qualifying_qualification_id, student_id)
    REFERENCES student_qualification(id, student_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT student_enrollment_official_number_nonempty CHECK (
    length(btrim(official_number)) > 0
  ),
  CONSTRAINT student_enrollment_cancellation_reason_nonempty CHECK (
    cancellation_reason IS NULL OR length(btrim(cancellation_reason)) > 0
  ),
  CONSTRAINT student_enrollment_professional_only_supervisor CHECK (
    academic_supervisor_id IS NULL OR enrollment_type = 'PROFESSIONAL'
  ),
  CONSTRAINT student_enrollment_lifecycle_fields_coherent CHECK (
    (
      status = 'ACTIVE'
      AND completion_date IS NULL
      AND cancellation_date IS NULL
      AND cancellation_reason IS NULL
    ) OR (
      status = 'COMPLETED'
      AND completion_date IS NOT NULL
      AND completion_date >= enrollment_date
      AND cancellation_date IS NULL
      AND cancellation_reason IS NULL
    ) OR (
      status = 'CANCELLED'
      AND completion_date IS NULL
      AND cancellation_date IS NOT NULL
      AND cancellation_date >= enrollment_date
    )
  )
);

CREATE FUNCTION enforce_student_enrollment_immutable_owner() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.student_id IS DISTINCT FROM OLD.student_id THEN
    RAISE EXCEPTION 'student_enrollment.student_id is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER student_enrollment_immutable_owner
BEFORE UPDATE OF student_id ON student_enrollment
FOR EACH ROW EXECUTE FUNCTION enforce_student_enrollment_immutable_owner();

CREATE FUNCTION enforce_student_enrollment_operating_faculty() RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM department WHERE id = NEW.department_id AND faculty_id = 1
  ) THEN
    RAISE EXCEPTION 'Enrollment department must belong to the fixed operating faculty' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER student_enrollment_operating_faculty
BEFORE INSERT OR UPDATE OF department_id ON student_enrollment
FOR EACH ROW EXECUTE FUNCTION enforce_student_enrollment_operating_faculty();

CREATE FUNCTION prevent_reparenting_enrollment_department() RETURNS TRIGGER AS $$
BEGIN
  IF OLD.faculty_id = 1 AND NEW.faculty_id IS DISTINCT FROM 1 THEN
    IF EXISTS (
      SELECT 1 FROM student_enrollment WHERE department_id = OLD.id
    ) THEN
      RAISE EXCEPTION 'Department is referenced by an enrollment and cannot leave the operating faculty' USING ERRCODE = '23001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER department_prevent_enrollment_reparent
BEFORE UPDATE OF faculty_id ON department
FOR EACH ROW EXECUTE FUNCTION prevent_reparenting_enrollment_department();

CREATE UNIQUE INDEX student_enrollment_one_active_per_student_idx
  ON student_enrollment(student_id)
  WHERE status = 'ACTIVE';

CREATE INDEX student_enrollment_student_id_status_id_idx
  ON student_enrollment(student_id, status, id);
CREATE INDEX student_enrollment_qualifying_qualification_id_idx
  ON student_enrollment(qualifying_qualification_id);
CREATE INDEX student_enrollment_department_id_idx
  ON student_enrollment(department_id);
CREATE INDEX student_enrollment_academic_supervisor_id_idx
  ON student_enrollment(academic_supervisor_id);
CREATE INDEX student_enrollment_status_enrollment_date_id_idx
  ON student_enrollment(status, enrollment_date, id);

REVOKE ALL ON student_enrollment FROM PUBLIC, graduate_runtime;
GRANT SELECT, INSERT, UPDATE ON student_enrollment TO graduate_runtime;
REVOKE ALL ON SEQUENCE student_enrollment_id_seq FROM PUBLIC, graduate_runtime;
GRANT USAGE, SELECT ON SEQUENCE student_enrollment_id_seq TO graduate_runtime;

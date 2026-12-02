BEGIN;

ALTER TABLE file_operation ADD COLUMN delete_unlink_started BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE file_operation
  ADD CONSTRAINT file_operation_delete_target_required CHECK (
    (kind <> 'DELETE' AND NOT delete_unlink_started) OR (
      kind = 'DELETE'
      AND document_id IS NOT NULL
      AND request_fingerprint IS NOT NULL
      AND staging_key IS NULL
      AND status IN ('IN_PROGRESS', 'COMPLETED')
      AND (status <> 'COMPLETED' OR delete_unlink_started)
    )
  ),
  DROP CONSTRAINT file_operation_state_coherent,
  ADD CONSTRAINT file_operation_state_coherent CHECK (
    (
      status IN ('IN_PROGRESS', 'CLEANUP_PENDING')
      AND completed_at IS NULL
      AND (
        (error_status IS NULL AND error_code IS NULL AND error_message IS NULL)
        OR (
          (status = 'CLEANUP_PENDING' OR kind = 'DELETE')
          AND error_status IS NOT NULL
          AND error_code IS NOT NULL
          AND error_message IS NOT NULL
        )
      )
    ) OR (
      status = 'COMPLETED'
      AND document_id IS NOT NULL
      AND completed_at IS NOT NULL
      AND claim_token IS NULL
      AND error_status IS NULL
      AND error_code IS NULL
      AND error_message IS NULL
    ) OR (
      status = 'FAILED'
      AND completed_at IS NOT NULL
      AND claim_token IS NULL
      AND error_status IS NOT NULL
      AND error_code IS NOT NULL
      AND error_message IS NOT NULL
    )
  );

CREATE UNIQUE INDEX file_operation_delete_document_key
  ON file_operation(document_id) WHERE kind = 'DELETE';

COMMIT;

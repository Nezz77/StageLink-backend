ALTER TABLE booking_documents
  ADD COLUMN pdf_snapshot_sha256 char(64),
  ADD CONSTRAINT booking_documents_pdf_snapshot_integrity
    CHECK (
      pdf_snapshot_sha256 IS NULL
      OR (status = 'ready' AND pdf_sha256 IS NOT NULL AND pdf_snapshot_sha256 ~ '^[0-9a-f]{64}$')
    );

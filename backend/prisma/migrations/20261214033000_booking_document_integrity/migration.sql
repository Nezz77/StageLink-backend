ALTER TABLE booking_documents
  ADD COLUMN pdf_sha256 char(64),
  ADD COLUMN pdf_byte_length integer,
  ADD CONSTRAINT booking_documents_pdf_integrity
    CHECK (
      (pdf_sha256 IS NULL AND pdf_byte_length IS NULL)
      OR (
        status = 'ready'
        AND pdf_sha256 IS NOT NULL
        AND pdf_sha256 ~ '^[0-9a-f]{64}$'
        AND pdf_byte_length IS NOT NULL
        AND pdf_byte_length BETWEEN 1 AND 1048576
      )
    );

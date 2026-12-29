-- Documentos fixos do clube ('estatutos', 'regulamento'): um ficheiro de cada. NULL são os outros anexos.
ALTER TABLE email_attachments ADD COLUMN IF NOT EXISTS kind VARCHAR(30) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_attachments_kind ON email_attachments(kind);

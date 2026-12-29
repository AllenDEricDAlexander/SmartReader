CREATE TABLE IF NOT EXISTS pdf_outline_overrides
(
    document_key TEXT PRIMARY KEY NOT NULL,
    outline_json TEXT NOT NULL
);

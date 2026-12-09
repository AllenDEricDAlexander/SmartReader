CREATE TABLE knowledge_chunks
(
    paper_id    TEXT    NOT NULL,
    chunk_id    TEXT    NOT NULL,
    page        INTEGER NOT NULL CHECK (page >= 1),
    title       TEXT    NOT NULL,
    content_key TEXT    NOT NULL,
    child_text  TEXT    NOT NULL,
    parent_text TEXT    NOT NULL,
    PRIMARY KEY (paper_id, chunk_id)
);

CREATE INDEX knowledge_chunks_content ON knowledge_chunks (paper_id, content_key);

CREATE
VIRTUAL TABLE knowledge_chunks_fts USING fts5(
    title, child_text,
    content = 'knowledge_chunks',
    content_rowid = 'rowid',
    tokenize = 'trigram'
);

-- The bundled SQLite is newer than 3.42. Remove old FTS postings immediately
-- when a formerly public document is removed from the index.
INSERT INTO knowledge_chunks_fts(knowledge_chunks_fts, rank)
VALUES ('secure-delete', 1);

CREATE TRIGGER knowledge_chunks_insert
    AFTER INSERT
    ON knowledge_chunks
BEGIN
    INSERT INTO knowledge_chunks_fts(rowid, title, child_text) VALUES (NEW.rowid, NEW.title, NEW.child_text);
END;

CREATE TRIGGER knowledge_chunks_delete
    AFTER DELETE
    ON knowledge_chunks
BEGIN
    INSERT INTO knowledge_chunks_fts(knowledge_chunks_fts, rowid, title, child_text)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.child_text);
END;

CREATE TRIGGER knowledge_chunks_update
    AFTER UPDATE
    ON knowledge_chunks
BEGIN
    INSERT INTO knowledge_chunks_fts(knowledge_chunks_fts, rowid, title, child_text)
    VALUES ('delete', OLD.rowid, OLD.title, OLD.child_text);
    INSERT INTO knowledge_chunks_fts(rowid, title, child_text) VALUES (NEW.rowid, NEW.title, NEW.child_text);
END;

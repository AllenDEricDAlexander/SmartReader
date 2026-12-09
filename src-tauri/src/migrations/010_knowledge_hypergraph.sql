CREATE TABLE kg_paper_status
(
    paper_id        TEXT PRIMARY KEY,
    content_key     TEXT    NOT NULL,
    model_key       TEXT    NOT NULL,
    embedding_key   TEXT,
    status          TEXT    NOT NULL CHECK (status IN ('ready', 'error')),
    entity_count    INTEGER NOT NULL DEFAULT 0,
    hyperedge_count INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT    NOT NULL
);

CREATE TABLE kg_entities
(
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    normalized_name TEXT    NOT NULL UNIQUE,
    entity_type     TEXT    NOT NULL CHECK (entity_type IN
                                            ('method', 'dataset', 'metric', 'task', 'concept', 'author', 'other')),
    description     TEXT    NOT NULL DEFAULT '',
    embedding       BLOB,
    paper_count     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE kg_hyperedges
(
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id  TEXT    NOT NULL REFERENCES kg_paper_status (paper_id) ON DELETE CASCADE,
    page      INTEGER NOT NULL CHECK (page >= 1),
    chunk_id  TEXT    NOT NULL,
    summary   TEXT    NOT NULL,
    edge_kind TEXT    NOT NULL CHECK (edge_kind IN ('binary', 'hyper')),
    weight    REAL    NOT NULL CHECK (weight BETWEEN 0 AND 1),
    embedding BLOB
);
CREATE INDEX kg_hyperedges_paper ON kg_hyperedges (paper_id, chunk_id);

CREATE TABLE kg_hyperedge_members
(
    hyperedge_id        INTEGER NOT NULL REFERENCES kg_hyperedges (id) ON DELETE CASCADE,
    entity_id           INTEGER NOT NULL REFERENCES kg_entities (id) ON DELETE CASCADE,
    role                TEXT    NOT NULL,
    -- The first mention in each paper carries its scoped entity metadata.
    mention_name        TEXT,
    mention_type        TEXT,
    mention_description TEXT,
    mention_embedding   BLOB,
    PRIMARY KEY (hyperedge_id, entity_id)
);
CREATE INDEX kg_members_entity ON kg_hyperedge_members (entity_id, hyperedge_id);

CREATE TABLE kg_communities
(
    id        INTEGER PRIMARY KEY,
    level     INTEGER NOT NULL,
    title     TEXT    NOT NULL,
    summary   TEXT    NOT NULL,
    embedding BLOB
);

CREATE TABLE kg_community_entities
(
    community_id INTEGER NOT NULL REFERENCES kg_communities (id) ON DELETE CASCADE,
    entity_id    INTEGER NOT NULL REFERENCES kg_entities (id) ON DELETE CASCADE,
    PRIMARY KEY (community_id, entity_id)
);
CREATE INDEX kg_community_entities_entity ON kg_community_entities (entity_id, community_id);

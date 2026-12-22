-- Keep the topology with its source so eviction, encryption, backups and
-- relocation include both. Pre-012 embeddings are upgraded on first search.
ALTER TABLE knowledge_vector_cache ADD COLUMN hnsw_graph BLOB;
ALTER TABLE knowledge_vector_cache ADD COLUMN hnsw_digest BLOB;
-- A graph-only repair must not invalidate an in-flight embedding replacement.
ALTER TABLE knowledge_vector_cache ADD COLUMN vector_revision INTEGER NOT NULL DEFAULT 0;

-- Keep the hot lookup off the payload's overflow pages. Even fetching a
-- trailing 32-byte digest from a large SQLite record can walk the full BLOB.
CREATE INDEX knowledge_hnsw_scope ON knowledge_vector_cache (
    paper_id, model_key, dimension, content_key, chunk_count,
    length(vectors), typeof(hnsw_graph), hnsw_digest, vector_revision
);

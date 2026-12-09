CREATE TABLE IF NOT EXISTS ai_usage_logs
(
    id
    INTEGER
    PRIMARY
    KEY
    AUTOINCREMENT,
    created_at
    TEXT
    NOT
    NULL,
    day_bucket
    TEXT
    NOT
    NULL,
    scene
    TEXT
    NOT
    NULL
    CHECK (
    scene
    IN
(
    'library_chat',
    'direct_chat',
    'reader_chat',
    'enrich',
    'embedding',
    'hypergraph',
    'rerank',
    'probe'
)),
    provider_id TEXT,
    provider_name TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK
(
    prompt_tokens
    >=
    0
),
    completion_tokens INTEGER NOT NULL DEFAULT 0 CHECK
(
    completion_tokens
    >=
    0
),
    reasoning_tokens INTEGER NOT NULL DEFAULT 0 CHECK
(
    reasoning_tokens
    >=
    0
),
    cached_tokens INTEGER NOT NULL DEFAULT 0 CHECK
(
    cached_tokens
    >=
    0
),
    total_tokens INTEGER NOT NULL DEFAULT 0 CHECK
(
    total_tokens
    >=
    0
),
    estimated INTEGER NOT NULL DEFAULT 0 CHECK
(
    estimated
    IN
(
    0,
    1
)),
    latency_ms INTEGER NOT NULL DEFAULT 0 CHECK
(
    latency_ms
    >=
    0
),
    status TEXT NOT NULL CHECK
(
    status
    IN
(
    'success',
    'error',
    'cancelled'
)),
    error_summary TEXT CHECK
(
    length
(
    error_summary
) <= 200)
    );

CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_created_at ON ai_usage_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_day_scene ON ai_usage_logs(day_bucket, scene);
CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_model ON ai_usage_logs(provider_name, model);

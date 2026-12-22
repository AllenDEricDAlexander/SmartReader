#[cfg(test)]
mod benchmark;
mod hnsw;
mod index;

use crate::db::DatabaseState;
use crate::{sql, sql_params};
use hnsw::{Hnsw, Vectors};
pub(crate) use index::IndexCache;
use index::{Encoded, Paper};
use rbatis::{Executor, RBatis};
use rbs::Value;
use serde::{Deserialize, Serialize};
use std::cmp::{Ordering, Reverse};
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;

/// Bound each resident paper and the complete session-only IPC payload.
const MAX_VALUES: usize = 8 * 1024 * 1024;
const MAX_LIMIT: usize = 64;
const MAX_CHUNKS: usize = 20_000;
const MAX_TEXT_BYTES: usize = 64 * 1024 * 1024;
const MIN_COSINE: f32 = 0.15;

#[derive(Debug, thiserror::Error)]
pub enum KnowledgeError {
    #[error("KNOWLEDGE_INVALID: invalid retrieval parameters, vectors or document identity")]
    Invalid,
    #[error("KNOWLEDGE_STORAGE: local knowledge storage is unavailable")]
    Storage,
    #[error("KNOWLEDGE_LOCKED: durable indexes require an eligible public document")]
    Locked,
}

impl serde::Serialize for KnowledgeError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

impl From<rbatis::Error> for KnowledgeError {
    fn from(_: rbatis::Error) -> Self {
        Self::Storage
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheKey {
    pub paper_id: String,
    pub model_key: String,
    pub content_key: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorCache {
    pub key: CacheKey,
    pub vectors: Vec<Vec<f32>>,
}

#[derive(Debug, Deserialize)]
pub struct VectorEntry {
    pub id: String,
    pub vector: Vec<f32>,
}

#[derive(Debug, Serialize)]
pub struct VectorHit {
    pub id: String,
    pub score: f32,
}

/// One retrieval scope. `paperIds` name public papers whose vectors are read
/// directly from the durable cache, so only the query vector crosses IPC.
/// `entries` carry the session-only vectors of unlocked encrypted papers, which
/// never reach durable storage.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorScope {
    pub query: Vec<f32>,
    pub limit: usize,
    pub model_key: String,
    #[serde(default)]
    pub paper_ids: Vec<String>,
    #[serde(default)]
    pub entries: Vec<VectorEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStatus {
    pub paper_id: String,
    pub model_key: String,
    pub content_key: String,
    pub dimension: usize,
    pub chunk_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkContent {
    page: usize,
    title: String,
    child_text: String,
    parent_text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicChunk {
    chunk_id: String,
    #[serde(flatten)]
    content: ChunkContent,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkBatch {
    paper_id: String,
    content_key: String,
    chunks: Vec<PublicChunk>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkCacheKey {
    paper_id: String,
    content_key: String,
    chunk_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionChunk {
    id: String,
    paper_id: String,
    #[serde(flatten)]
    content: ChunkContent,
    vector: Option<Vec<f32>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridScope {
    question: String,
    query: Option<Vec<f32>>,
    limit: usize,
    model_key: Option<String>,
    #[serde(default)]
    paper_ids: Vec<String>,
    #[serde(default)]
    content_keys: HashMap<String, String>,
    #[serde(default)]
    entries: Vec<SessionChunk>,
    k: Option<usize>,
    vector_weight: Option<f64>,
    bm25_weight: Option<f64>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum HitSource {
    Vector,
    Bm25,
    Hybrid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridHit {
    id: String,
    score: f64,
    source: HitSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    vector_score: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bm25_score: Option<f64>,
}

fn hex_identity(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Finite cosine scores only; validation rejects NaN before ranking.
#[derive(Debug, PartialEq)]
struct Ranked {
    score: f32,
    paper: usize,
    ordinal: usize,
}

impl Eq for Ranked {}

impl Ord for Ranked {
    fn cmp(&self, other: &Self) -> Ordering {
        self.score
            .partial_cmp(&other.score)
            .unwrap_or(Ordering::Equal)
            .then_with(|| other.paper.cmp(&self.paper))
            .then_with(|| other.ordinal.cmp(&self.ordinal))
    }
}

impl PartialOrd for Ranked {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Merge bounded HNSW results across papers and the ephemeral session graph.
struct TopK {
    limit: usize,
    heap: BinaryHeap<Reverse<Ranked>>,
}

impl TopK {
    fn new(limit: usize) -> Self {
        Self {
            limit,
            heap: BinaryHeap::with_capacity(limit),
        }
    }

    fn offer(&mut self, candidate: Ranked) {
        if self.heap.len() < self.limit {
            self.heap.push(Reverse(candidate));
        } else if self
            .heap
            .peek()
            .is_some_and(|Reverse(weakest)| *weakest < candidate)
        {
            self.heap.pop();
            self.heap.push(Reverse(candidate));
        }
    }

    fn merge(&mut self, paper: usize, neighbors: Vec<(usize, f32)>) {
        for (ordinal, score) in neighbors {
            self.offer(Ranked {
                paper,
                ordinal,
                score,
            });
        }
    }

    fn ranked(self) -> Vec<Ranked> {
        let mut ranked: Vec<Ranked> = self.heap.into_iter().map(|Reverse(item)| item).collect();
        ranked.sort_by(|a, b| b.cmp(a));
        ranked
    }
}

fn valid_vector(vector: &[f32], dimension: usize) -> bool {
    vector.len() == dimension
        && vector.iter().all(|x| x.is_finite())
        && vector.iter().any(|x| *x != 0.0)
}

fn validate_key(key: &CacheKey) -> Result<(), KnowledgeError> {
    if [&key.paper_id, &key.model_key, &key.content_key]
        .iter()
        .any(|value| value.len() != 64 || !value.bytes().all(|x| x.is_ascii_hexdigit()))
    {
        return Err(KnowledgeError::Invalid);
    }
    Ok(())
}

async fn public_paper(db: &dyn Executor, id: &str) -> Result<bool, KnowledgeError> {
    Ok(sql::scalar(
        db,
        "SELECT EXISTS(SELECT 1 FROM research_library_state, json_each(data_json, '$.papers')
         WHERE json_extract(value, '$.id') = ?1 AND json_extract(value, '$.kind') = 'plain'
           AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0)",
        sql_params![id],
    )
    .await?)
}

/// A late embedding job must not displace a newer model or a new text revision.
#[derive(PartialEq)]
struct IndexSource {
    content_key: Option<String>,
    count: usize,
    vector_revision: Option<i64>,
}

async fn index_source(db: &dyn Executor, paper: &str) -> Result<IndexSource, KnowledgeError> {
    let row = sql::one(
        db,
        "SELECT min(content_key) AS content, count(*) AS chunks,
                (SELECT vector_revision FROM knowledge_vector_cache WHERE paper_id=?1) AS revision
         FROM knowledge_chunks WHERE paper_id=?1",
        sql_params![paper],
    )
    .await?;
    Ok(IndexSource {
        content_key: row.get(0)?,
        count: row.get(1)?,
        vector_revision: row.get(2)?,
    })
}

#[cfg(test)]
pub(crate) async fn save_cache(rb: &RBatis, cache: VectorCache) -> Result<(), KnowledgeError> {
    build_and_save(rb, &Mutex::default(), cache).await
}

pub(crate) async fn build_and_save(
    rb: &RBatis,
    indexes: &Mutex<IndexCache>,
    cache: VectorCache,
) -> Result<(), KnowledgeError> {
    validate_key(&cache.key)?;
    let dimension = cache.vectors.first().map(Vec::len).unwrap_or(0);
    if !(1..=4096).contains(&dimension)
        || cache.vectors.len() > MAX_CHUNKS
        || cache.vectors.len() * dimension > MAX_VALUES
        || cache.vectors.iter().any(|v| !valid_vector(v, dimension))
    {
        return Err(KnowledgeError::Invalid);
    }
    // Building a graph is CPU-intensive. Keep both the Tokio workers and
    // the single SQLite connection available until the short atomic write.
    let count = cache.vectors.len();
    let key = cache.key.clone();
    let source = index_source(rb, &key.paper_id).await?;
    if source
        .content_key
        .as_ref()
        .is_some_and(|content| content != &key.content_key || source.count != count)
    {
        return Err(KnowledgeError::Invalid);
    }
    let (encoded, graph) =
        tokio::task::spawn_blocking(move || Encoded::build(&key, dimension, cache.vectors))
            .await
            .map_err(|_| KnowledgeError::Storage)??;
    let mut indexes = indexes.lock().await;
    commit_cache(rb, &mut indexes, cache.key, source, encoded, graph).await
}

async fn commit_cache(
    rb: &RBatis,
    indexes: &mut IndexCache,
    key: CacheKey,
    source: IndexSource,
    encoded: Encoded,
    graph: Hnsw,
) -> Result<(), KnowledgeError> {
    let (count, dimension) = graph.shape();
    let revision = source
        .vector_revision
        .unwrap_or(0)
        .checked_add(1)
        .ok_or(KnowledgeError::Invalid)?;
    let tx = sql::begin(rb).await?;
    let result = async {
        tx.exec("PRAGMA secure_delete = ON", vec![]).await?;
        if !public_paper(&tx, &key.paper_id).await? {
            return Err(KnowledgeError::Locked);
        }
        if index_source(&tx, &key.paper_id).await? != source {
            return Err(KnowledgeError::Invalid);
        }
        tx.exec(
            "DELETE FROM knowledge_vector_cache WHERE paper_id = ?1",
            sql_params![key.paper_id],
        )
        .await?;
        let mut args = sql_params![
            key.paper_id,
            key.model_key,
            key.content_key,
            dimension,
            count,
            revision
        ];
        args.extend([
            Value::Binary(encoded.raw),
            Value::Binary(encoded.links),
            Value::Binary(encoded.digest.clone()),
        ]);
        tx.exec(
            "INSERT INTO knowledge_vector_cache
             (paper_id, model_key, content_key, dimension, chunk_count, vector_revision,
              vectors, hnsw_graph, hnsw_digest)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            args,
        )
        .await?;
        Ok(())
    }
    .await;
    sql::finish(&tx, result).await?;
    indexes.insert(&key.paper_id, graph, encoded.digest);
    Ok(())
}

/// Publish one paper's original, unnormalized vectors to a cloud store.
pub(crate) async fn read_cache(
    rb: &RBatis,
    key: CacheKey,
) -> Result<Option<VectorCache>, KnowledgeError> {
    validate_key(&key)?;
    let Some(row) = sql::optional(
        rb,
        "SELECT dimension, chunk_count, vectors FROM knowledge_vector_cache
         WHERE paper_id = ?1 AND model_key = ?2 AND content_key = ?3
         AND EXISTS(SELECT 1 FROM research_library_state, json_each(data_json, '$.papers')
             WHERE json_extract(value, '$.id') = ?1 AND json_extract(value, '$.kind') = 'plain'
               AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0)",
        sql_params![key.paper_id, key.model_key, key.content_key],
    )
    .await?
    else {
        return Ok(None);
    };
    let dimension: usize = row.get(0)?;
    let count: usize = row.get(1)?;
    let payload: Vec<u8> = row.get(2)?;
    if dimension == 0
        || dimension > 4096
        || count > MAX_CHUNKS
        || count * dimension > MAX_VALUES
        || payload.len() != count * dimension * 4
    {
        return Err(KnowledgeError::Invalid);
    }
    let vectors: Vec<Vec<f32>> = payload
        .chunks_exact(dimension * 4)
        .map(|chunk| {
            chunk
                .as_chunks::<4>()
                .0
                .iter()
                .map(|x| f32::from_le_bytes(*x))
                .collect()
        })
        .collect();
    if vectors.iter().any(|v| !valid_vector(v, dimension)) {
        return Err(KnowledgeError::Invalid);
    }
    Ok(Some(VectorCache { key, vectors }))
}

/// Read membership and the exact cache identities in one snapshot. Do not
/// hold the SQLite connection while loading, repairing or searching graphs.
pub(crate) async fn search_scope(
    cache: &mut IndexCache,
    rb: &RBatis,
    scope: VectorScope,
) -> Result<Vec<VectorHit>, KnowledgeError> {
    let plan = {
        let tx = sql::read(rb).await?;
        let result = vector_plan(&tx, scope, None).await;
        sql::finish(&tx, result).await?
    };
    plan.search(rb, cache).await
}

struct VectorPlan {
    query: Vec<f32>,
    limit: usize,
    papers: Vec<Paper>,
    session: Vec<VectorEntry>,
}

async fn vector_plan(
    db: &dyn Executor,
    mut scope: VectorScope,
    fingerprints: Option<&HashMap<String, (String, usize)>>,
) -> Result<VectorPlan, KnowledgeError> {
    let dimension = scope.query.len();
    let mut requested = HashSet::new();
    let mut ids = HashSet::new();
    if !(1..=4096).contains(&dimension)
        || !hnsw::normalize(&mut scope.query)
        || !(1..=MAX_LIMIT).contains(&scope.limit)
        || !hex_identity(&scope.model_key)
        || scope.paper_ids.len() > MAX_CHUNKS
        || scope
            .paper_ids
            .iter()
            .any(|id| !hex_identity(id) || !requested.insert(id))
        || scope.entries.len() > MAX_CHUNKS
        || scope.entries.len() * dimension > MAX_VALUES
        || scope.entries.iter().any(|entry| {
            entry.id.is_empty()
                || entry.id.len() > 160
                || !entry
                    .id
                    .bytes()
                    .all(|x| x.is_ascii_alphanumeric() || b"_:-".contains(&x))
                || !ids.insert(&entry.id)
                || !valid_vector(&entry.vector, dimension)
        })
    {
        return Err(KnowledgeError::Invalid);
    }
    let mut papers = Vec::new();
    if !requested.is_empty() {
        let public = public_papers(db).await?;
        let selected =
            serde_json::to_string(&scope.paper_ids).map_err(|_| KnowledgeError::Invalid)?;
        let rows = sql::rows(
            db,
            "SELECT paper_id, content_key, chunk_count, length(vectors) AS payload_bytes,
                    CASE WHEN typeof(hnsw_digest)='blob' AND length(hnsw_digest)=32
                         AND typeof(hnsw_graph)='blob' THEN hnsw_digest END AS digest
             FROM knowledge_vector_cache
             WHERE model_key=?1 AND dimension=?2 AND paper_id IN (SELECT value FROM json_each(?3))
             ORDER BY paper_id",
            sql_params![scope.model_key, dimension, selected],
        )
        .await?;
        for row in rows {
            let paper_id: String = row.get(0)?;
            let content_key: String = row.get(1)?;
            let count: usize = row.get(2)?;
            if !public.contains(&paper_id)
                || fingerprints.is_some_and(|keys| {
                    !keys
                        .get(&paper_id)
                        .is_some_and(|(key, n)| *key == content_key && *n == count)
                })
            {
                continue;
            }
            let paper = Paper {
                key: CacheKey {
                    paper_id,
                    model_key: scope.model_key.clone(),
                    content_key,
                },
                count,
                dim: dimension,
                digest: row.get(4)?,
            };
            paper.validate(row.get(3)?)?;
            papers.push(paper);
        }
    }
    Ok(VectorPlan {
        query: scope.query,
        limit: scope.limit,
        papers,
        session: scope.entries,
    })
}

impl VectorPlan {
    async fn search(
        self,
        rb: &RBatis,
        cache: &mut IndexCache,
    ) -> Result<Vec<VectorHit>, KnowledgeError> {
        let Self {
            query,
            limit,
            papers,
            session,
        } = self;
        let query = Arc::new(query);
        // Consume hot partitions first. Sequentially loading a scope larger
        // than the cache would otherwise evict every warm hit before use.
        let mut warm = Vec::new();
        let mut cold = Vec::new();
        for (paper, metadata) in papers.iter().enumerate() {
            if let Some(index) = cache.resident(metadata) {
                warm.push((paper, index));
            } else {
                cold.push(paper);
            }
        }

        let mut top = TopK::new(limit);
        if !warm.is_empty() {
            let query = Arc::clone(&query);
            top = tokio::task::spawn_blocking(move || {
                for (paper, index) in warm {
                    top.merge(paper, index.search(&query, limit));
                }
                top
            })
            .await
            .map_err(|_| KnowledgeError::Storage)?;
        }
        for paper in cold {
            let index = cache.load_cold(rb, &papers[paper]).await?;
            let query = Arc::clone(&query);
            let neighbors = tokio::task::spawn_blocking(move || index.search(&query, limit))
                .await
                .map_err(|_| KnowledgeError::Storage)?;
            top.merge(paper, neighbors);
        }

        let mut session_ids = Vec::new();
        if !session.is_empty() {
            // Build inside this request only. Neither the database nor the
            // resident public index cache may outlive an unlock with this data.
            let (ids, neighbors) = tokio::task::spawn_blocking(move || {
                let mut ids = Vec::with_capacity(session.len());
                let mut data = Vec::with_capacity(session.len() * query.len());
                for entry in session {
                    ids.push(entry.id);
                    data.extend(entry.vector);
                }
                let matrix = Vectors::new(data, query.len()).ok_or(KnowledgeError::Invalid)?;
                Ok::<_, KnowledgeError>((ids, Hnsw::build(matrix).search(&query, limit)))
            })
            .await
            .map_err(|_| KnowledgeError::Storage)??;
            session_ids = ids;
            top.merge(papers.len(), neighbors);
        }
        Ok(top
            .ranked()
            .into_iter()
            .map(|item| VectorHit {
                id: match papers.get(item.paper) {
                    Some(paper) => format!("{}:{}", paper.key.paper_id, item.ordinal),
                    None => session_ids[item.ordinal].clone(),
                },
                score: item.score,
            })
            .collect())
    }
}

/// Reports which scoped papers already hold usable vectors, without moving any
/// vector across IPC. The webview compares the fingerprints and dimension to
/// decide what still needs embedding.
pub(crate) async fn cache_status(
    rb: &RBatis,
    paper_ids: Vec<String>,
) -> Result<Vec<CacheStatus>, KnowledgeError> {
    let mut requested = HashSet::new();
    if paper_ids.len() > 20000
        || paper_ids
            .iter()
            .any(|id| !hex_identity(id) || !requested.insert(id.clone()))
    {
        return Err(KnowledgeError::Invalid);
    }
    if requested.is_empty() {
        return Ok(Vec::new());
    }
    let scope = serde_json::to_string(&paper_ids).map_err(|_| KnowledgeError::Invalid)?;
    let rows = sql::rows(
        rb,
        "WITH public AS MATERIALIZED (
             SELECT json_extract(value, '$.id') AS paper_id
             FROM research_library_state, json_each(data_json, '$.papers')
             WHERE json_extract(value, '$.kind') = 'plain'
               AND json_type(value, '$.id') = 'text'
               AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0
         )
         SELECT c.paper_id, c.model_key, c.content_key, c.dimension, c.chunk_count
         FROM knowledge_vector_cache c
         WHERE c.paper_id IN (SELECT value FROM json_each(?1))
           AND c.paper_id IN (SELECT paper_id FROM public)
         ORDER BY c.paper_id",
        sql_params![scope],
    )
    .await?;
    let mut status = Vec::new();
    for row in rows {
        status.push(CacheStatus {
            paper_id: row.get(0)?,
            model_key: row.get(1)?,
            content_key: row.get(2)?,
            dimension: row.get(3)?,
            chunk_count: row.get(4)?,
        });
    }
    Ok(status)
}

async fn public_papers(db: &dyn Executor) -> Result<HashSet<String>, KnowledgeError> {
    let rows = sql::rows(
        db,
        "SELECT json_extract(value, '$.id') FROM research_library_state, json_each(data_json, '$.papers')
         WHERE json_extract(value, '$.kind') = 'plain'
           AND json_type(value, '$.id') = 'text'
           AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0",
        vec![],
    )
        .await?;
    Ok(rows
        .iter()
        .map(|row| row.get(0))
        .collect::<Result<_, _>>()?)
}

fn valid_chunk_content(content: &ChunkContent) -> bool {
    (1..=1_000_000).contains(&content.page)
        && content.title.len() <= 4096
        && content.child_text.len() <= 8192
        && content.parent_text.len() <= 24 * 1024
        && !content.child_text.trim().is_empty()
        && !content.parent_text.trim().is_empty()
        && [&content.title, &content.child_text, &content.parent_text]
            .iter()
            .all(|field| !field.contains('\0'))
}

fn text_size(content: &ChunkContent) -> usize {
    content.title.len() + content.child_text.len() + content.parent_text.len()
}

fn chunk_ordinal(id: &str, paper_id: &str) -> Option<usize> {
    let (paper, ordinal) = id.split_once(':')?;
    if paper != paper_id
        || ordinal.is_empty()
        || (ordinal.len() > 1 && ordinal.starts_with('0'))
        || !ordinal.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    ordinal
        .parse::<usize>()
        .ok()
        .filter(|value| *value < MAX_CHUNKS)
}

pub(crate) async fn save_chunks(rb: &RBatis, batch: ChunkBatch) -> Result<(), KnowledgeError> {
    if !hex_identity(&batch.paper_id)
        || !hex_identity(&batch.content_key)
        || batch.chunks.is_empty()
        || batch.chunks.len() > MAX_CHUNKS
        || batch.chunks.iter().enumerate().any(|(ordinal, chunk)| {
            chunk_ordinal(&chunk.chunk_id, &batch.paper_id) != Some(ordinal)
                || !valid_chunk_content(&chunk.content)
        })
        || batch
            .chunks
            .iter()
            .map(|chunk| text_size(&chunk.content))
            .sum::<usize>()
            > MAX_TEXT_BYTES
    {
        return Err(KnowledgeError::Invalid);
    }
    let tx = sql::begin(rb).await?;
    let result = async {
        tx.exec("PRAGMA secure_delete = ON", vec![]).await?;
        if !public_paper(&tx, &batch.paper_id).await? {
            return Err(KnowledgeError::Locked);
        }
        tx.exec(
            "DELETE FROM knowledge_chunks WHERE paper_id = ?1",
            sql_params![batch.paper_id],
        )
            .await?;
        for chunk in batch.chunks {
            let content = chunk.content;
            tx.exec(
                "INSERT INTO knowledge_chunks (paper_id, chunk_id, page, title, content_key, child_text, parent_text)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                sql_params![
                    batch.paper_id,
                    chunk.chunk_id,
                    content.page,
                    content.title,
                    batch.content_key,
                    content.child_text,
                    content.parent_text
                ],
            )
                .await?;
        }
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

pub(crate) async fn delete_chunks(
    rb: &RBatis,
    paper_ids: Vec<String>,
) -> Result<(), KnowledgeError> {
    let mut requested = HashSet::new();
    if paper_ids.len() > MAX_CHUNKS
        || paper_ids
            .iter()
            .any(|id| !hex_identity(id) || !requested.insert(id))
    {
        return Err(KnowledgeError::Invalid);
    }
    if paper_ids.is_empty() {
        return Ok(());
    }
    let ids = serde_json::to_string(&paper_ids).map_err(|_| KnowledgeError::Invalid)?;
    let tx = sql::begin(rb).await?;
    let result = async {
        tx.exec("PRAGMA secure_delete = ON", vec![]).await?;
        tx.exec(
            "DELETE FROM knowledge_chunks WHERE paper_id IN (SELECT value FROM json_each(?1))",
            sql_params![ids],
        )
        .await?;
        Ok(())
    }
    .await;
    sql::finish(&tx, result).await
}

pub(crate) async fn chunk_cache_status(
    rb: &RBatis,
    keys: Vec<ChunkCacheKey>,
) -> Result<Vec<String>, KnowledgeError> {
    let mut requested = HashSet::new();
    if keys.len() > MAX_CHUNKS
        || keys.iter().any(|key| {
            !hex_identity(&key.paper_id)
                || !hex_identity(&key.content_key)
                || !(1..=MAX_CHUNKS).contains(&key.chunk_count)
                || !requested.insert(&key.paper_id)
        })
    {
        return Err(KnowledgeError::Invalid);
    }
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    let scope = serde_json::to_string(&keys).map_err(|_| KnowledgeError::Invalid)?;
    let rows = sql::rows(
        rb,
        "WITH requested AS MATERIALIZED (
            SELECT key AS ordinal, json_extract(value, '$.paperId') AS paper_id,
                   json_extract(value, '$.contentKey') AS content_key,
                   json_extract(value, '$.chunkCount') AS chunk_count
            FROM json_each(?1)
         ), public AS MATERIALIZED (
            SELECT json_extract(value, '$.id') AS paper_id
            FROM research_library_state, json_each(data_json, '$.papers')
            WHERE json_extract(value, '$.kind') = 'plain'
              AND json_type(value, '$.id') = 'text'
              AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0
         )
         SELECT r.paper_id FROM requested r
         WHERE r.paper_id IN (SELECT paper_id FROM public)
           AND r.chunk_count = (SELECT count(*) FROM knowledge_chunks
               WHERE paper_id = r.paper_id AND content_key = r.content_key)
         ORDER BY r.ordinal",
        sql_params![scope],
    )
    .await?;
    Ok(rows
        .iter()
        .map(|row| row.get(0))
        .collect::<Result<_, _>>()?)
}

#[derive(Default)]
struct SearchTerms {
    indexed: Vec<String>,
    short: Vec<String>,
    fallback: Vec<String>,
}

fn cjk(character: char) -> bool {
    matches!(character, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'
        | '\u{ac00}'..='\u{d7af}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{323af}')
}

fn collect_term(terms: &mut SearchTerms, chars: &[char], is_cjk: bool) {
    fn push_unique(list: &mut Vec<String>, value: String, limit: usize) {
        if list.len() < limit && !list.contains(&value) {
            list.push(value);
        }
    }
    if chars.is_empty() {
        return;
    }
    if is_cjk {
        if chars.len() <= 2 {
            push_unique(&mut terms.short, chars.iter().collect(), 12);
        }
        // FTS5 trigram cannot match a two-character word. Keep a bounded set
        // of pairs for a scoped fallback when a longer question has no match.
        for pair in chars.windows(2).take(16) {
            push_unique(&mut terms.fallback, pair.iter().collect(), 16);
        }
        if (3..=20).contains(&chars.len()) {
            push_unique(&mut terms.indexed, chars.iter().collect(), 32);
        }
        for triple in chars.windows(3).take(32) {
            push_unique(&mut terms.indexed, triple.iter().collect(), 32);
        }
    } else if (2..=128).contains(&chars.len()) {
        let word: String = chars.iter().collect();
        if matches!(
            word.as_str(),
            "the"
                | "are"
                | "for"
                | "and"
                | "what"
                | "where"
                | "which"
                | "how"
                | "please"
                | "about"
                | "is"
                | "to"
                | "of"
                | "on"
                | "be"
                | "do"
                | "in"
                | "an"
                | "or"
                | "as"
                | "at"
                | "by"
        ) {
            return;
        }
        if chars.len() == 2 {
            push_unique(&mut terms.short, word, 12);
        } else {
            push_unique(&mut terms.indexed, word, 32);
        }
    }
}

fn search_terms(question: &str) -> SearchTerms {
    let mut terms = SearchTerms::default();
    let mut run = Vec::new();
    let mut was_cjk = false;
    for character in question.to_lowercase().chars() {
        let is_cjk = cjk(character);
        let is_word = is_cjk || character.is_alphanumeric();
        if !is_word || (is_cjk != was_cjk && !run.is_empty()) {
            collect_term(&mut terms, &run, was_cjk);
            run.clear();
        }
        if is_word {
            run.push(character);
            was_cjk = is_cjk;
        }
    }
    collect_term(&mut terms, &run, was_cjk);
    terms
}

#[derive(Deserialize)]
struct LexicalHit {
    id: String,
    score: f64,
}

async fn public_lexical(
    db: &dyn Executor,
    scope: &str,
    terms: &SearchTerms,
    limit: usize,
) -> Result<Vec<LexicalHit>, KnowledgeError> {
    let mut lexical: Vec<LexicalHit> = Vec::new();
    if !terms.indexed.is_empty() {
        // Quote each app-generated term and bind the complete expression; the
        // question cannot inject FTS operators, column names, or SQL.
        let expression = terms
            .indexed
            .iter()
            .map(|term| format!("\"{term}\""))
            .collect::<Vec<_>>()
            .join(" OR ");
        lexical = sql::query(
            db,
            "SELECT c.chunk_id AS id, -bm25(knowledge_chunks_fts, 1.5, 1.0) AS score
             FROM knowledge_chunks_fts JOIN knowledge_chunks c ON c.rowid = knowledge_chunks_fts.rowid
             JOIN json_each(?2) s ON s.key = c.paper_id AND s.value = c.content_key
             WHERE knowledge_chunks_fts MATCH ?1
             ORDER BY score DESC, c.chunk_id LIMIT ?3",
            sql_params![expression, scope, limit],
        )
            .await?;
    }

    let short = if !terms.short.is_empty() {
        &terms.short
    } else if lexical.is_empty() {
        &terms.fallback
    } else {
        &terms.short
    };
    if !short.is_empty() && lexical.len() < limit {
        let terms_json = serde_json::to_string(short).map_err(|_| KnowledgeError::Invalid)?;
        let rows: Vec<LexicalHit> = sql::query(
            db,
            "SELECT c.chunk_id AS id, SUM(1.5 * (instr(lower(c.title), term.value) > 0)
                    + (instr(lower(c.child_text), term.value) > 0)) AS score
             FROM json_each(?1) s JOIN knowledge_chunks c ON c.paper_id = s.key AND c.content_key = s.value
             CROSS JOIN json_each(?2) term
             GROUP BY c.chunk_id HAVING score > 0
             ORDER BY score DESC, c.chunk_id LIMIT ?3",
            sql_params![scope, terms_json, limit],
        )
            .await?;
        let mut seen: HashSet<String> = lexical.iter().map(|hit| hit.id.clone()).collect();
        for hit in rows {
            if seen.insert(hit.id.clone()) {
                lexical.push(hit);
            }
            if lexical.len() == limit {
                break;
            }
        }
    }
    Ok(lexical)
}

fn session_lexical(entries: &[SessionChunk], terms: &SearchTerms, limit: usize) -> Vec<LexicalHit> {
    let mut ranked = Vec::new();
    for entry in entries {
        let title = entry.content.title.to_lowercase();
        let prose = entry.content.child_text.to_lowercase();
        let score = |query: &[String]| -> f64 {
            query
                .iter()
                .map(|term| {
                    f64::from(u8::from(title.contains(term))) * 1.5
                        + f64::from(u8::from(prose.contains(term)))
                })
                .sum()
        };
        let primary = score(&terms.indexed) + score(&terms.short);
        let score = if primary > 0.0 {
            primary
        } else {
            0.25 * score(&terms.fallback)
        };
        if score > 0.0 {
            ranked.push(LexicalHit {
                id: entry.id.clone(),
                score,
            });
        }
    }
    ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.id.cmp(&b.id)));
    ranked.truncate(limit);
    ranked
}

async fn encrypted_papers(db: &dyn Executor) -> Result<HashSet<String>, KnowledgeError> {
    let rows = sql::rows(
        db,
        "SELECT json_extract(value, '$.id') FROM research_library_state, json_each(data_json, '$.papers')
         WHERE json_extract(value, '$.kind') = 'encrypted' AND json_type(value, '$.id') = 'text'",
        vec![],
    )
        .await?;
    Ok(rows
        .iter()
        .map(|row| row.get(0))
        .collect::<Result<_, _>>()?)
}

/// Merge native BM25 and transient lexical rankings by position, since they
/// score different corpora. The merged order is the lexical input to RRF.
fn merge_lexical(
    durable: Vec<LexicalHit>,
    session: Vec<LexicalHit>,
    limit: usize,
) -> Vec<LexicalHit> {
    let mut durable = durable.into_iter();
    let mut session = session.into_iter();
    let mut combined = Vec::with_capacity(limit);
    while combined.len() < limit {
        let public = durable.next();
        let private = session.next();
        if public.is_none() && private.is_none() {
            break;
        }
        combined.extend(public);
        if combined.len() < limit {
            combined.extend(private);
        }
    }
    combined
}

fn fuse_hits(
    vectors: Vec<VectorHit>,
    lexical: Vec<LexicalHit>,
    limit: usize,
    k: usize,
    vector_weight: f64,
    bm25_weight: f64,
) -> Vec<HybridHit> {
    let mut fused = HashMap::new();
    for (rank, hit) in vectors
        .into_iter()
        .filter(|hit| hit.score >= MIN_COSINE)
        .enumerate()
    {
        let score = vector_weight / (k + rank + 1) as f64;
        fused.insert(
            hit.id.clone(),
            HybridHit {
                id: hit.id,
                score,
                source: HitSource::Vector,
                vector_score: Some(hit.score),
                bm25_score: None,
            },
        );
    }
    for (rank, hit) in lexical.into_iter().enumerate() {
        let score = bm25_weight / (k + rank + 1) as f64;
        fused
            .entry(hit.id.clone())
            .and_modify(|value| {
                value.score += score;
                value.source = HitSource::Hybrid;
                value.bm25_score = Some(hit.score);
            })
            .or_insert(HybridHit {
                id: hit.id,
                score,
                source: HitSource::Bm25,
                vector_score: None,
                bm25_score: Some(hit.score),
            });
    }
    let mut hits: Vec<_> = fused.into_values().collect();
    hits.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.id.cmp(&b.id)));
    hits.truncate(limit);
    hits
}

pub(crate) async fn search_hybrid(
    cache: &mut IndexCache,
    rb: &RBatis,
    scope: HybridScope,
) -> Result<Vec<HybridHit>, KnowledgeError> {
    let k = scope.k.unwrap_or(60);
    let vector_weight = scope.vector_weight.unwrap_or(1.0);
    let bm25_weight = scope.bm25_weight.unwrap_or(1.0);
    let mut requested = HashSet::new();
    let mut session_ids = HashSet::new();
    let dimension = scope.query.as_ref().map_or(0, Vec::len);
    if !(1..=MAX_LIMIT).contains(&scope.limit)
        || !(1..=1000).contains(&k)
        || !(0.0..=100.0).contains(&vector_weight)
        || !(0.0..=100.0).contains(&bm25_weight)
        || vector_weight + bm25_weight == 0.0
        || scope.question.trim().is_empty()
        || scope.question.chars().count() > 4000
        || scope.question.contains('\0')
        || scope.paper_ids.len() > MAX_CHUNKS
        || scope.content_keys.len() != scope.paper_ids.len()
        || scope.paper_ids.iter().any(|id| {
            !hex_identity(id)
                || !requested.insert(id)
                || !scope
                    .content_keys
                    .get(id)
                    .is_some_and(|key| hex_identity(key))
        })
        || scope
            .model_key
            .as_ref()
            .is_some_and(|key| !hex_identity(key))
        || scope.query.as_ref().is_some_and(|query| {
            !(1..=4096).contains(&dimension)
                || scope.model_key.is_none()
                || !valid_vector(query, dimension)
        })
        || scope.entries.len() > MAX_CHUNKS
        || scope.entries.iter().any(|entry| {
            !hex_identity(&entry.paper_id)
                || requested.contains(&entry.paper_id)
                || chunk_ordinal(&entry.id, &entry.paper_id).is_none()
                || !session_ids.insert(&entry.id)
                || !valid_chunk_content(&entry.content)
                || entry
                    .vector
                    .as_ref()
                    .is_some_and(|vector| !valid_vector(vector, dimension))
        })
        || scope
            .entries
            .iter()
            .map(|entry| text_size(&entry.content))
            .sum::<usize>()
            > MAX_TEXT_BYTES
        || scope
            .entries
            .iter()
            .filter_map(|entry| entry.vector.as_ref().map(Vec::len))
            .sum::<usize>()
            > MAX_VALUES
    {
        return Err(KnowledgeError::Invalid);
    }

    let limit = scope.limit;
    let (plan, lexical) = {
        let tx = sql::read(rb).await?;
        let result = search_hybrid_snapshot(&tx, scope, vector_weight, bm25_weight).await;
        sql::finish(&tx, result).await?
    };
    let vectors = match plan {
        Some(plan) => plan.search(rb, cache).await?,
        None => Vec::new(),
    };
    Ok(fuse_hits(
        vectors,
        lexical,
        limit,
        k,
        vector_weight,
        bm25_weight,
    ))
}

async fn search_hybrid_snapshot(
    db: &dyn Executor,
    scope: HybridScope,
    vector_weight: f64,
    bm25_weight: f64,
) -> Result<(Option<VectorPlan>, Vec<LexicalHit>), KnowledgeError> {
    let public = public_papers(db).await?;
    let private = if scope.entries.is_empty() {
        HashSet::new()
    } else {
        encrypted_papers(db).await?
    };
    let public_scope: HashMap<_, _> = scope
        .content_keys
        .into_iter()
        .filter(|(id, _)| public.contains(id))
        .collect();
    // The webview owns unlock state and supplies only accessible session text.
    // Check the durable record type again here and never pass it to SQLite.
    let session: Vec<SessionChunk> = scope
        .entries
        .into_iter()
        .filter(|entry| private.contains(&entry.paper_id) && !public.contains(&entry.paper_id))
        .collect();
    let scope_json = serde_json::to_string(&public_scope).map_err(|_| KnowledgeError::Invalid)?;
    let lexical = if bm25_weight > 0.0 {
        let terms = search_terms(&scope.question);
        let durable = if public_scope.is_empty() {
            Vec::new()
        } else {
            public_lexical(db, &scope_json, &terms, scope.limit).await?
        };
        merge_lexical(
            durable,
            session_lexical(&session, &terms, scope.limit),
            scope.limit,
        )
    } else {
        Vec::new()
    };

    let vectors = match (scope.query, scope.model_key) {
        (Some(query), Some(model_key)) if vector_weight > 0.0 => {
            let fingerprints = {
                let rows = sql::rows(
                    db,
                    "SELECT c.paper_id, c.content_key, count(*)
                     FROM json_each(?1) s JOIN knowledge_chunks c ON c.paper_id = s.key AND c.content_key = s.value
                     GROUP BY c.paper_id, c.content_key",
                    sql_params![scope_json],
                )
                    .await?;
                rows.iter()
                    .map(|row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))
                    .collect::<Result<HashMap<_, _>, rbatis::Error>>()?
            };
            Some(
                vector_plan(
                    db,
                    VectorScope {
                        query,
                        model_key,
                        limit: scope.limit,
                        paper_ids: fingerprints.keys().cloned().collect(),
                        entries: session
                            .into_iter()
                            .filter_map(|entry| {
                                entry.vector.map(|vector| VectorEntry {
                                    id: entry.id,
                                    vector,
                                })
                            })
                            .collect(),
                    },
                    Some(&fingerprints),
                )
                .await?,
            )
        }
        _ => None,
    };
    Ok((vectors, lexical))
}

#[tauri::command]
pub async fn knowledge_chunk_cache_status(
    keys: Vec<ChunkCacheKey>,
    database: State<'_, DatabaseState>,
) -> Result<Vec<String>, KnowledgeError> {
    chunk_cache_status(&database.active.read().await.rb, keys).await
}

#[tauri::command]
pub async fn save_knowledge_chunks(
    batch: ChunkBatch,
    database: State<'_, DatabaseState>,
) -> Result<(), KnowledgeError> {
    let active = database.active.read().await;
    let _guard = active.indexes.lock().await;
    save_chunks(&active.rb, batch).await
}

#[tauri::command]
pub async fn delete_knowledge_chunks(
    paper_ids: Vec<String>,
    database: State<'_, DatabaseState>,
) -> Result<(), KnowledgeError> {
    let active = database.active.read().await;
    let _guard = active.indexes.lock().await;
    delete_chunks(&active.rb, paper_ids).await
}

#[tauri::command]
pub async fn search_knowledge_hybrid(
    scope: HybridScope,
    database: State<'_, DatabaseState>,
) -> Result<Vec<HybridHit>, KnowledgeError> {
    let active = database.active.read().await;
    let mut cache = active.indexes.lock().await;
    search_hybrid(&mut cache, &active.rb, scope).await
}

#[tauri::command]
pub async fn read_knowledge_cache(
    key: CacheKey,
    database: State<'_, DatabaseState>,
) -> Result<Option<VectorCache>, KnowledgeError> {
    read_cache(&database.active.read().await.rb, key).await
}

#[tauri::command]
pub async fn knowledge_cache_status(
    paper_ids: Vec<String>,
    database: State<'_, DatabaseState>,
) -> Result<Vec<CacheStatus>, KnowledgeError> {
    cache_status(&database.active.read().await.rb, paper_ids).await
}

#[tauri::command]
pub async fn search_knowledge_scope(
    scope: VectorScope,
    database: State<'_, DatabaseState>,
) -> Result<Vec<VectorHit>, KnowledgeError> {
    let active = database.active.read().await;
    let mut cache = active.indexes.lock().await;
    search_scope(&mut cache, &active.rb, scope).await
}

#[tauri::command]
pub async fn write_knowledge_cache(
    cache: VectorCache,
    database: State<'_, DatabaseState>,
) -> Result<(), KnowledgeError> {
    let active = database.active.read().await;
    build_and_save(&active.rb, &active.indexes, cache).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{apply_migrations, open_memory};
    use serde_json::json;

    async fn connection() -> RBatis {
        let connection = open_memory().await;
        apply_migrations(&connection).await.unwrap();
        connection
            .exec(
                "INSERT INTO research_library_state (id, revision, data_json) VALUES (1, 0, ?1)
            ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json",
                sql_params![json!({"papers":[{"id":"a".repeat(64),"kind":"plain"}]}).to_string()],
            )
            .await
            .unwrap();
        connection
    }

    fn cache() -> VectorCache {
        VectorCache {
            key: CacheKey {
                paper_id: "a".repeat(64),
                model_key: "b".repeat(64),
                content_key: "c".repeat(64),
            },
            vectors: vec![vec![1.0, 0.5, -0.5], vec![0.0, 1.0, 0.0]],
        }
    }

    fn chunks(paper: &str, content_key: &str, children: &[&str]) -> ChunkBatch {
        ChunkBatch {
            paper_id: paper.to_owned(),
            content_key: content_key.to_owned(),
            chunks: children
                .iter()
                .enumerate()
                .map(|(index, text)| PublicChunk {
                    chunk_id: format!("{paper}:{index}"),
                    content: ChunkContent {
                        page: index + 1,
                        title: "研究资料".into(),
                        child_text: (*text).into(),
                        parent_text: format!("前文。{text}后文。"),
                    },
                })
                .collect(),
        }
    }

    fn hybrid_scope(question: &str, papers: &[(&str, &str)]) -> HybridScope {
        HybridScope {
            question: question.into(),
            limit: 12,
            model_key: None,
            query: None,
            paper_ids: papers.iter().map(|(id, _)| (*id).into()).collect(),
            content_keys: papers
                .iter()
                .map(|(id, fingerprint)| ((*id).into(), (*fingerprint).into()))
                .collect(),
            entries: Vec::new(),
            k: None,
            vector_weight: None,
            bm25_weight: None,
        }
    }

    #[tokio::test]
    async fn searches_scoped_english_and_chinese_in_sqlite_without_embeddings() {
        let db = connection().await;
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let key = "c".repeat(64);
        db.exec(
            "UPDATE research_library_state SET data_json = ?1",
            sql_params![json!({"papers":[
                {"id":a,"kind":"plain"}, {"id":b,"kind":"plain"}
            ]})
            .to_string()],
        )
        .await
        .unwrap();
        save_chunks(
            &db,
            chunks(
                &a,
                &key,
                &[
                    "量子纠缠改变系统相互作用。大脑感知。",
                    "ReRank improves precision in AI.",
                ],
            ),
        )
        .await
        .unwrap();
        save_chunks(&db, chunks(&b, &key, &["量子纠缠 ReRank ReRank ReRank"]))
            .await
            .unwrap();

        for (question, ordinal) in [
            ("脑", 0),
            ("量子", 0),
            ("AI", 1),
            ("量子纠缠有什么用途？", 0),
            (r#"how does "ReRank" work?"#, 1),
        ] {
            let hits = search_hybrid(
                &mut IndexCache::default(),
                &db,
                hybrid_scope(question, &[(&a, &key)]),
            )
            .await
            .unwrap();
            assert_eq!(hits.len(), 1, "{question}");
            assert_eq!(hits[0].id, format!("{a}:{ordinal}"));
            assert_eq!(hits[0].source, HitSource::Bm25);
        }
        let hits = search_hybrid(
            &mut IndexCache::default(),
            &db,
            hybrid_scope("ReRank", &[(&a, &"d".repeat(64))]),
        )
        .await
        .unwrap();
        assert!(hits.is_empty());
        let status = chunk_cache_status(
            &db,
            vec![ChunkCacheKey {
                paper_id: a.clone(),
                content_key: key.clone(),
                chunk_count: 2,
            }],
        )
        .await
        .unwrap();
        assert_eq!(status, vec![a.clone()]);
        let status = chunk_cache_status(
            &db,
            vec![ChunkCacheKey {
                paper_id: a.clone(),
                content_key: key.clone(),
                chunk_count: 1,
            }],
        )
        .await
        .unwrap();
        assert!(status.is_empty());

        save_chunks(&db, chunks(&a, &"d".repeat(64), &["替换后的新词 newword"]))
            .await
            .unwrap();
        let rerank_hits =
            "SELECT count(*) FROM knowledge_chunks_fts WHERE knowledge_chunks_fts MATCH 'rerank'";
        assert_eq!(
            sql::scalar::<i64>(&db, rerank_hits, vec![]).await.unwrap(),
            1
        );
        delete_chunks(&db, vec![b]).await.unwrap();
        let gone: i64 = sql::scalar(&db, rerank_hits, vec![]).await.unwrap();
        assert_eq!(gone, 0);
    }

    #[tokio::test]
    async fn filters_dense_scores_before_fusion_and_uses_the_matching_chunk_fingerprint() {
        let db = connection().await;
        let paper = "a".repeat(64);
        let key = "c".repeat(64);
        let stale_key = "d".repeat(64);
        let model_key = "b".repeat(64);
        let records = || VectorCache {
            key: CacheKey {
                paper_id: paper.clone(),
                content_key: key.clone(),
                model_key: model_key.clone(),
            },
            vectors: vec![
                vec![1.0, 0.0],
                vec![0.0, 1.0],
                vec![0.9, 0.1],
                vec![0.0, -1.0],
            ],
        };
        // A previous embedding can predate the active chunk fingerprint.
        let mut stale = records();
        stale.key.content_key = stale_key;
        save_cache(&db, stale).await.unwrap();
        save_chunks(
            &db,
            chunks(
                &paper,
                &key,
                &[
                    "relevant photon",
                    "irrelevant photon",
                    "dense context",
                    "unrelated",
                ],
            ),
        )
        .await
        .unwrap();
        let scope = || {
            let mut scope = hybrid_scope("photon", &[(&paper, &key)]);
            scope.query = Some(vec![1.0, 0.0]);
            scope.model_key = Some(model_key.clone());
            scope
        };
        assert!(search_hybrid(&mut IndexCache::default(), &db, scope())
            .await
            .unwrap()
            .iter()
            .all(|hit| hit.source == HitSource::Bm25));
        save_cache(&db, records()).await.unwrap();
        let hits = search_hybrid(&mut IndexCache::default(), &db, scope())
            .await
            .unwrap();
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].id, format!("{paper}:0"));
        assert_eq!(hits[0].source, HitSource::Hybrid);
        assert!((hits[0].score - 2.0 / 61.0).abs() < 1e-12);
        assert_eq!(hits[1].source, HitSource::Bm25);
        assert_eq!(hits[2].source, HitSource::Vector);
        assert!(hits[1].vector_score.is_none());
    }

    #[tokio::test]
    async fn private_entries_are_scoped_and_remain_outside_durable_indexes() {
        let db = connection().await;
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let c = "c".repeat(64);
        let key = "d".repeat(64);
        db.exec("UPDATE research_library_state SET data_json = ?1", sql_params![json!({"papers":[
            {"id":a,"kind":"plain"}, {"id":b,"kind":"encrypted"}, {"id":c,"kind":"plain", "paper":{"knowledgeExcluded":true}}
        ]}).to_string()]).await.unwrap();
        for id in [&b, &c] {
            assert!(matches!(
                save_chunks(&db, chunks(id, &key, &["private marker"])).await,
                Err(KnowledgeError::Locked)
            ));
        }
        let mut isolated = hybrid_scope("private", &[]);
        isolated.query = Some(vec![1.0, 0.0]);
        isolated.model_key = Some("f".repeat(64));
        isolated.entries = [&b, &c]
            .iter()
            .map(|id| SessionChunk {
                id: format!("{id}:0"),
                paper_id: (*id).to_string(),
                content: ChunkContent {
                    page: 2,
                    title: "private".into(),
                    child_text: "private marker".into(),
                    parent_text: "longer parent".into(),
                },
                vector: Some(vec![1.0, 0.0]),
            })
            .collect();
        let hits = search_hybrid(&mut IndexCache::default(), &db, isolated)
            .await
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, format!("{b}:0"));
        assert_eq!(hits[0].source, HitSource::Hybrid);
        assert!(search_hybrid(
            &mut IndexCache::default(),
            &db,
            hybrid_scope("private", &[])
        )
        .await
        .unwrap()
        .is_empty());
        assert_eq!(
            sql::scalar::<i64>(&db, "SELECT count(*) FROM knowledge_chunks", vec![])
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn rejects_noncanonical_ordinals_and_wrong_fingerprint_scope() {
        let db = connection().await;
        let id = "a".repeat(64);
        let key = "c".repeat(64);
        let mut batch = chunks(&id, &key, &["可检索文本"]);
        batch.chunks[0].chunk_id = format!("{id}:00");
        assert!(matches!(
            save_chunks(&db, batch).await,
            Err(KnowledgeError::Invalid)
        ));
        let mut wrong_scope = hybrid_scope("可检索", &[(&id, &key)]);
        wrong_scope.content_keys.clear();
        assert!(matches!(
            search_hybrid(&mut IndexCache::default(), &db, wrong_scope).await,
            Err(KnowledgeError::Invalid)
        ));
    }

    fn session_scope(entries: Vec<VectorEntry>, query: Vec<f32>) -> VectorScope {
        VectorScope {
            query,
            limit: 20,
            model_key: "b".repeat(64),
            paper_ids: Vec::new(),
            entries,
        }
    }

    #[tokio::test]
    async fn ranks_session_vectors_and_keeps_each_request_scope_isolated() {
        let connection = connection().await;
        let hits = search_scope(
            &mut IndexCache::default(),
            &connection,
            session_scope(
                vec![
                    VectorEntry {
                        id: "paper_b:0".into(),
                        vector: vec![0.0, 1.0],
                    },
                    VectorEntry {
                        id: "paper_a:4".into(),
                        vector: vec![1.0, 0.0],
                    },
                ],
                vec![1.0, 0.0],
            ),
        )
        .await
        .unwrap();
        assert_eq!(hits[0].id, "paper_a:4");
        assert!((hits[0].score - 1.0).abs() < 0.0001);
        let next = search_scope(
            &mut IndexCache::default(),
            &connection,
            session_scope(
                vec![VectorEntry {
                    id: "paper_b:0".into(),
                    vector: vec![0.0, 1.0],
                }],
                vec![1.0, 0.0],
            ),
        )
        .await
        .unwrap();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].id, "paper_b:0");
    }

    #[tokio::test]
    async fn ranks_the_durable_cache_without_moving_vectors_across_ipc() {
        let connection = connection().await;
        connection
            .exec(
                "UPDATE research_library_state SET data_json=?1",
                sql_params![json!({"papers":[
                    {"id":"a".repeat(64),"kind":"plain"},
                    {"id":"b".repeat(64),"kind":"plain"},
                ]})
                .to_string()],
            )
            .await
            .unwrap();
        for (paper, vectors) in [
            ("a".repeat(64), vec![vec![1.0, 0.0], vec![0.0, 1.0]]),
            ("b".repeat(64), vec![vec![0.9, 0.1]]),
        ] {
            save_cache(
                &connection,
                VectorCache {
                    key: CacheKey {
                        paper_id: paper,
                        model_key: "b".repeat(64),
                        content_key: "c".repeat(64),
                    },
                    vectors,
                },
            )
            .await
            .unwrap();
        }
        let hits = search_scope(
            &mut IndexCache::default(),
            &connection,
            VectorScope {
                query: vec![1.0, 0.0],
                limit: 10,
                model_key: "b".repeat(64),
                paper_ids: vec!["a".repeat(64), "b".repeat(64)],
                entries: Vec::new(),
            },
        )
        .await
        .unwrap();
        assert_eq!(
            hits.iter().map(|hit| hit.id.clone()).collect::<Vec<_>>(),
            vec![
                format!("{}:0", "a".repeat(64)),
                format!("{}:0", "b".repeat(64)),
                format!("{}:1", "a".repeat(64)),
            ]
        );
        assert!((hits[0].score - 1.0).abs() < 0.0001);
        assert!(hits[1].score > 0.9 && hits[1].score < 1.0);
        assert!(hits[2].score.abs() < 0.0001);
    }

    #[tokio::test]
    async fn scoped_search_excludes_unselected_private_and_stale_caches() {
        let connection = connection().await;
        save_cache(&connection, cache()).await.unwrap();
        let scope = async |paper_ids: Vec<String>, query: Vec<f32>| {
            search_scope(
                &mut IndexCache::default(),
                &connection,
                VectorScope {
                    query,
                    limit: 10,
                    model_key: "b".repeat(64),
                    paper_ids,
                    entries: Vec::new(),
                },
            )
            .await
        };
        assert!(scope(vec!["d".repeat(64)], vec![1.0, 0.0, 0.0])
            .await
            .unwrap()
            .is_empty());
        // A cache written for another embedding dimension is skipped rather than
        // ranked, so `cache_status` can drive a re-index instead of failing.
        assert!(scope(vec!["a".repeat(64)], vec![1.0, 0.0])
            .await
            .unwrap()
            .is_empty());
        assert_eq!(
            scope(vec!["a".repeat(64)], vec![1.0, 0.0, 0.0])
                .await
                .unwrap()
                .len(),
            2
        );
        assert!(matches!(
            search_scope(
                &mut IndexCache::default(),
                &connection,
                VectorScope {
                    query: vec![1.0, 0.0, 0.0],
                    limit: 10,
                    model_key: "not-a-fingerprint".into(),
                    paper_ids: vec!["a".repeat(64)],
                    entries: Vec::new(),
                },
            )
            .await,
            Err(KnowledgeError::Invalid)
        ));
        connection
            .exec(
                "UPDATE research_library_state SET data_json=?1",
                sql_params![
                    json!({"papers":[{"id":"a".repeat(64),"kind":"encrypted"}]}).to_string()
                ],
            )
            .await
            .unwrap();
        assert!(scope(vec!["a".repeat(64)], vec![1.0, 0.0, 0.0])
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn merges_session_vectors_with_the_durable_scope() {
        let connection = connection().await;
        save_cache(&connection, cache()).await.unwrap();
        let hits = search_scope(
            &mut IndexCache::default(),
            &connection,
            VectorScope {
                query: vec![0.0, 1.0, 0.0],
                limit: 2,
                model_key: "b".repeat(64),
                paper_ids: vec!["a".repeat(64)],
                entries: vec![VectorEntry {
                    id: "session_paper:7".into(),
                    vector: vec![0.0, 2.0, 0.0],
                }],
            },
        )
        .await
        .unwrap();
        // Equal scores resolve toward the durable scope, so the ordering of a
        // merged result stays stable between requests.
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].id, format!("{}:1", "a".repeat(64)));
        assert!((hits[0].score - 1.0).abs() < 0.0001);
        assert_eq!(hits[1].id, "session_paper:7");
        assert!((hits[1].score - 1.0).abs() < 0.0001);
    }

    #[tokio::test]
    async fn reports_cache_fingerprints_for_public_papers_only() {
        let connection = connection().await;
        save_cache(&connection, cache()).await.unwrap();
        let status = cache_status(&connection, vec!["a".repeat(64), "d".repeat(64)])
            .await
            .unwrap();
        assert_eq!(status.len(), 1);
        assert_eq!(status[0].paper_id, "a".repeat(64));
        assert_eq!(status[0].content_key, "c".repeat(64));
        assert_eq!(status[0].dimension, 3);
        assert_eq!(status[0].chunk_count, 2);
        assert!(cache_status(&connection, vec!["short".into()])
            .await
            .is_err());
        connection
            .exec(
                "UPDATE research_library_state SET data_json=?1",
                sql_params![
                    json!({"papers":[{"id":"a".repeat(64),"kind":"encrypted"}]}).to_string()
                ],
            )
            .await
            .unwrap();
        assert!(cache_status(&connection, vec!["a".repeat(64)])
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn persists_compact_cache_and_replaces_obsolete_fingerprints() {
        let connection = connection().await;
        let key = cache().key.clone();
        save_cache(&connection, cache()).await.unwrap();
        assert_eq!(
            read_cache(&connection, key.clone())
                .await
                .unwrap()
                .unwrap()
                .vectors,
            cache().vectors
        );
        let length: i64 = sql::scalar(
            &connection,
            "SELECT length(vectors) FROM knowledge_vector_cache",
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(length, 2 * 3 * 4);
        let row = sql::one(
            &connection,
            "SELECT typeof(vectors), vectors FROM knowledge_vector_cache",
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(row.get::<String>(0).unwrap(), "blob");
        assert_eq!(
            row.get::<Vec<u8>>(1).unwrap(),
            [1.0_f32, 0.5, -0.5, 0.0, 1.0, 0.0]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect::<Vec<_>>()
        );
        let mut replacement = cache();
        replacement.key.model_key = "d".repeat(64);
        save_cache(&connection, replacement).await.unwrap();
        assert!(read_cache(&connection, key).await.unwrap().is_none());
        assert_eq!(
            sql::scalar::<i64>(
                &connection,
                "SELECT count(*) FROM knowledge_vector_cache",
                vec![]
            )
            .await
            .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn never_saves_or_reads_private_vectors_in_durable_cache() {
        let connection = connection().await;
        save_cache(&connection, cache()).await.unwrap();
        connection
            .exec(
                "UPDATE research_library_state SET data_json=?1",
                sql_params![
                    json!({"papers":[{"id":"a".repeat(64),"kind":"encrypted"}]}).to_string()
                ],
            )
            .await
            .unwrap();
        assert!(read_cache(&connection, cache().key)
            .await
            .unwrap()
            .is_none());
        assert!(matches!(
            save_cache(&connection, cache()).await,
            Err(KnowledgeError::Locked)
        ));
    }

    #[tokio::test]
    async fn rejects_invalid_vectors_and_duplicate_identities() {
        let connection = connection().await;
        let rank = async |entries, query| {
            search_scope(
                &mut IndexCache::default(),
                &connection,
                session_scope(entries, query),
            )
            .await
        };
        for vector in [
            vec![0.0, 0.0],
            vec![f32::NAN, 1.0],
            vec![f32::INFINITY, 1.0],
        ] {
            assert!(matches!(
                rank(vec![], vector).await,
                Err(KnowledgeError::Invalid)
            ));
        }
        assert!(matches!(
            rank(
                vec![VectorEntry {
                    id: "a".into(),
                    vector: vec![1.0]
                }],
                vec![1.0, 0.0]
            )
            .await,
            Err(KnowledgeError::Invalid)
        ));
        assert!(matches!(
            rank(
                vec![
                    VectorEntry {
                        id: "a".into(),
                        vector: vec![1.0]
                    },
                    VectorEntry {
                        id: "a".into(),
                        vector: vec![1.0]
                    }
                ],
                vec![1.0]
            )
            .await,
            Err(KnowledgeError::Invalid)
        ));
    }

    #[tokio::test]
    async fn normalizes_extreme_finite_values_without_nan_scores() {
        let connection = connection().await;
        let hits = search_scope(
            &mut IndexCache::default(),
            &connection,
            session_scope(
                vec![VectorEntry {
                    id: "large".into(),
                    vector: vec![f32::MAX, f32::MAX],
                }],
                vec![f32::MAX, f32::MAX],
            ),
        )
        .await
        .unwrap();
        assert!((hits[0].score - 1.0).abs() < 0.0001);
    }

    fn public_scope() -> VectorScope {
        VectorScope {
            query: vec![0.0, 1.0, 0.0],
            limit: 1,
            model_key: "b".repeat(64),
            paper_ids: vec!["a".repeat(64)],
            entries: Vec::new(),
        }
    }

    #[tokio::test]
    async fn repairs_pre_hnsw_or_damaged_graphs_without_changing_embeddings() {
        let db = connection().await;
        let key = cache().key;
        let raw: Vec<u8> = cache()
            .vectors
            .into_iter()
            .flatten()
            .flat_map(f32::to_le_bytes)
            .collect();
        db.exec(
            "INSERT INTO knowledge_vector_cache (paper_id,model_key,content_key,dimension,chunk_count,vectors)
             VALUES (?1,?2,?3,3,2,?4)",
            sql_params![key.paper_id, key.model_key, key.content_key, Value::Binary(raw.clone())],
        ).await.unwrap();
        for damage in [
            None,
            Some("UPDATE knowledge_vector_cache SET hnsw_graph=X'5352484E53573031FF'"),
            Some("UPDATE knowledge_vector_cache SET hnsw_digest=zeroblob(32)"),
            Some("UPDATE knowledge_vector_cache SET hnsw_digest='bad'"),
        ] {
            if let Some(statement) = damage {
                db.exec(statement, vec![]).await.unwrap();
            }
            let hits = search_scope(&mut IndexCache::default(), &db, public_scope())
                .await
                .unwrap();
            assert_eq!(hits[0].id, format!("{}:1", key.paper_id));
            let row = sql::one(
                &db,
                "SELECT vectors, hnsw_graph, hnsw_digest FROM knowledge_vector_cache",
                vec![],
            )
            .await
            .unwrap();
            assert_eq!(row.get::<Vec<u8>>(0).unwrap(), raw);
            assert!(row.get::<Vec<u8>>(1).unwrap().starts_with(b"SRHNSW01"));
            assert_eq!(row.get::<Vec<u8>>(2).unwrap().len(), 32);
            // A second cold load must use the persisted graph without any repair.
            db.exec("PRAGMA query_only = ON", vec![]).await.unwrap();
            search_scope(&mut IndexCache::default(), &db, public_scope())
                .await
                .unwrap();
            db.exec("PRAGMA query_only = OFF", vec![]).await.unwrap();
        }
        db.exec(
            "UPDATE knowledge_vector_cache SET vectors=zeroblob(24)",
            vec![],
        )
        .await
        .unwrap();
        assert!(matches!(
            search_scope(&mut IndexCache::default(), &db, public_scope()).await,
            Err(KnowledgeError::Invalid)
        ));
    }

    #[tokio::test]
    async fn warm_indexes_follow_replacement_and_membership_even_with_the_same_fingerprint() {
        let db = connection().await;
        let mut indexes = IndexCache::default();
        save_cache(&db, cache()).await.unwrap();
        let paper = cache().key.paper_id;
        let first = search_scope(&mut indexes, &db, public_scope())
            .await
            .unwrap();
        assert_eq!(first[0].id, format!("{paper}:1"));
        let plan = vector_plan(&db, public_scope(), None).await.unwrap();
        let warm = indexes.resident(&plan.papers[0]).unwrap();
        let second = search_scope(&mut indexes, &db, public_scope())
            .await
            .unwrap();
        assert_eq!(first[0].id, second[0].id);
        assert!(Arc::ptr_eq(
            &warm,
            &indexes.resident(&plan.papers[0]).unwrap()
        ));

        let mut replacement = cache();
        replacement.vectors.swap(0, 1);
        save_cache(&db, replacement).await.unwrap();
        let updated = search_scope(&mut indexes, &db, public_scope())
            .await
            .unwrap();
        assert_eq!(updated[0].id, format!("{paper}:0"));
        let current = vector_plan(&db, public_scope(), None).await.unwrap();
        assert!(indexes.resident(&plan.papers[0]).is_none());
        for snapshot in [
            json!({"papers":[{"id":paper,"kind":"encrypted"}]}),
            json!({"papers":[{"id":paper,"kind":"plain","paper":{"knowledgeExcluded":true}}]}),
            json!({"papers":[]}),
        ] {
            assert!(indexes.resident(&current.papers[0]).is_some());
            indexes.retain_public(&snapshot);
            assert!(indexes.resident(&current.papers[0]).is_none());
            search_scope(&mut indexes, &db, public_scope())
                .await
                .unwrap();
        }
    }

    #[tokio::test]
    async fn mismatched_chunk_writes_leave_the_current_graph_intact() {
        let db = connection().await;
        let key = cache().key;
        save_chunks(
            &db,
            chunks(&key.paper_id, &key.content_key, &["one", "two"]),
        )
        .await
        .unwrap();
        save_cache(&db, cache()).await.unwrap();
        let mut stale = cache();
        stale.key.content_key = "d".repeat(64);
        assert!(matches!(
            save_cache(&db, stale).await,
            Err(KnowledgeError::Invalid)
        ));
        let mut incomplete = cache();
        incomplete.vectors.pop();
        assert!(matches!(
            save_cache(&db, incomplete).await,
            Err(KnowledgeError::Invalid)
        ));
        assert_eq!(
            read_cache(&db, key).await.unwrap().unwrap().vectors,
            cache().vectors
        );
    }

    #[tokio::test]
    async fn late_build_cannot_replace_a_newer_generation_or_repopulate_the_hot_cache() {
        let db = connection().await;
        let key = cache().key;
        save_cache(&db, cache()).await.unwrap();
        let early = index_source(&db, &key.paper_id).await.unwrap();
        let (encoded, graph) = Encoded::build(&key, 3, cache().vectors).unwrap();
        let mut replacement = cache();
        replacement.vectors.swap(0, 1);
        let mut indexes = Mutex::new(IndexCache::default());
        build_and_save(&db, &indexes, replacement).await.unwrap();
        let plan = vector_plan(&db, public_scope(), None).await.unwrap();
        let current = indexes.get_mut().resident(&plan.papers[0]).unwrap();
        assert!(matches!(
            commit_cache(&db, indexes.get_mut(), key, early, encoded, graph).await,
            Err(KnowledgeError::Invalid)
        ));
        let hits = search_scope(indexes.get_mut(), &db, public_scope())
            .await
            .unwrap();
        assert_eq!(hits[0].id, format!("{}:0", "a".repeat(64)));
        assert!(Arc::ptr_eq(
            &current,
            &indexes.get_mut().resident(&plan.papers[0]).unwrap()
        ));
        let cold = search_scope(&mut IndexCache::default(), &db, public_scope())
            .await
            .unwrap();
        assert_eq!(hits[0].id, cold[0].id);
    }
}

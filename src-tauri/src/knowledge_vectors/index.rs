//! Public partitions are immutable. SQLite owns both the original vectors and
//! the derived graph. Only matching digests may reuse a decoded partition.
use super::hnsw::{Hnsw, Vectors};
use super::{CacheKey, KnowledgeError, MAX_CHUNKS, MAX_VALUES};
use crate::{sql, sql_params};
use rbatis::{Executor, RBatis};
use rbs::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const MAX_RESIDENT_BYTES: usize = 128 * 1024 * 1024;

pub(super) struct Paper {
    pub key: CacheKey,
    pub count: usize,
    pub dim: usize,
    pub digest: Option<Vec<u8>>,
}

struct Resident {
    digest: Vec<u8>,
    graph: Arc<Hnsw>,
    bytes: usize,
    last_used: u64,
}

/// Owned by the active database. A storage switch drops its decoded indexes.
/// Session data never passes through this cache.
#[derive(Default)]
pub(crate) struct IndexCache {
    entries: HashMap<String, Resident>,
    bytes: usize,
    clock: u64,
}

impl IndexCache {
    pub(crate) fn retain_public(&mut self, library: &serde_json::Value) {
        if self.entries.is_empty() {
            return;
        }
        let public: HashSet<_> = library["papers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["kind"] == "plain" && p["paper"]["knowledgeExcluded"] != true)
            .filter_map(|p| p["id"].as_str())
            .collect();
        self.entries.retain(|id, _| public.contains(id.as_str()));
        self.bytes = self.entries.values().map(|v| v.bytes).sum();
    }

    pub(super) fn resident(&mut self, paper: &Paper) -> Option<Arc<Hnsw>> {
        let old = self.entries.get_mut(&paper.key.paper_id)?;
        if Some(&old.digest) != paper.digest.as_ref() {
            return None;
        }
        self.clock += 1;
        old.last_used = self.clock;
        Some(Arc::clone(&old.graph))
    }

    fn remove(&mut self, id: &str) {
        if let Some(old) = self.entries.remove(id) {
            self.bytes -= old.bytes;
        }
    }

    pub(super) async fn load_cold(
        &mut self,
        rb: &RBatis,
        paper: &Paper,
    ) -> Result<Arc<Hnsw>, KnowledgeError> {
        let (graph, digest) = load_partition(rb, paper).await?;
        Ok(self.insert(&paper.key.paper_id, graph, digest))
    }

    pub(super) fn insert(&mut self, id: &str, graph: Hnsw, digest: Vec<u8>) -> Arc<Hnsw> {
        self.clock += 1;
        let graph = Arc::new(graph);
        self.remove(id);
        let bytes = graph.memory_bytes();
        while self.bytes + bytes > MAX_RESIDENT_BYTES {
            let Some((oldest, _)) = self.entries.iter().min_by_key(|(_, item)| item.last_used)
            else {
                return graph;
            };
            let oldest = oldest.clone();
            self.bytes -= self.entries.remove(&oldest).unwrap().bytes;
        }
        self.bytes += bytes;
        self.entries.insert(
            id.to_owned(),
            Resident {
                digest,
                graph: Arc::clone(&graph),
                bytes,
                last_used: self.clock,
            },
        );
        graph
    }
}

fn checksum(key: &CacheKey, dim: usize, raw: &[u8], graph: &[u8]) -> Vec<u8> {
    Sha256::new()
        .chain_update(&key.paper_id)
        .chain_update(&key.model_key)
        .chain_update(&key.content_key)
        .chain_update((dim as u32).to_le_bytes())
        .chain_update((raw.len() as u32).to_le_bytes())
        .chain_update(raw)
        .chain_update(graph)
        .finalize()
        .to_vec()
}

pub(super) struct Encoded {
    pub raw: Vec<u8>,
    pub links: Vec<u8>,
    pub digest: Vec<u8>,
}

impl Encoded {
    fn new(key: &CacheKey, dim: usize, raw: Vec<u8>, index: &Hnsw) -> Self {
        let links = index.encode();
        let digest = checksum(key, dim, &raw, &links);
        Self { raw, links, digest }
    }

    pub(super) fn build(
        key: &CacheKey,
        dim: usize,
        vectors: Vec<Vec<f32>>,
    ) -> Result<(Self, Hnsw), KnowledgeError> {
        let values: Vec<_> = vectors.into_iter().flatten().collect();
        let raw = values.iter().flat_map(|v| v.to_le_bytes()).collect();
        let matrix = Vectors::new(values, dim).ok_or(KnowledgeError::Invalid)?;
        let index = Hnsw::build(matrix);
        Ok((Self::new(key, dim, raw, &index), index))
    }
}

async fn load_partition(rb: &RBatis, paper: &Paper) -> Result<(Hnsw, Vec<u8>), KnowledgeError> {
    let Paper {
        key, dim, count, ..
    } = paper;
    // Read just one cold partition. The count, dimension and contents can
    // change after the membership snapshot, e.g. a manual re-embedding.
    let row = sql::optional(
        rb,
        "SELECT vectors, CASE WHEN typeof(hnsw_graph)='blob' AND length(hnsw_graph) <= ?6
                              THEN hnsw_graph END AS graph
         FROM knowledge_vector_cache WHERE paper_id=?1 AND model_key=?2 AND content_key=?3
           AND dimension=?4 AND chunk_count=?5 AND length(vectors)=?7",
        sql_params![
            key.paper_id,
            key.model_key,
            key.content_key,
            dim,
            count,
            Hnsw::max_encoded_len(*count),
            count * dim * 4
        ],
    )
    .await?
    .ok_or(KnowledgeError::Invalid)?;
    let raw: Vec<u8> = row.get(0)?;
    let graph: Option<Vec<u8>> = row.get(1)?;
    drop(row);
    let dim = *dim;
    let expected = paper.digest.clone();
    let source = key.clone();
    let (index, digest, repair) = tokio::task::spawn_blocking(move || {
        let values = raw
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let mut vectors = Vectors::new(values, dim).ok_or(KnowledgeError::Invalid)?;
        if let (Some(bytes), Some(digest)) = (graph, expected) {
            if checksum(&source, dim, &raw, &bytes) == digest {
                match Hnsw::restore(vectors, &bytes) {
                    Ok(index) => return Ok((index, digest, None)),
                    Err(data) => vectors = data,
                }
            }
        }
        let index = Hnsw::build(vectors);
        let repair = Encoded::new(&source, dim, raw, &index);
        Ok::<_, KnowledgeError>((index, repair.digest.clone(), Some(repair)))
    })
    .await
    .map_err(|_| KnowledgeError::Storage)??;

    if let Some(repair) = repair {
        // A late repair must never recreate an evicted row or overwrite a
        // replacement, even when force-indexing reused the same fingerprints.
        let mut args = sql_params![key.paper_id, key.model_key, key.content_key, dim, count];
        args.extend([
            Value::Binary(repair.raw),
            Value::Binary(repair.links),
            Value::Binary(repair.digest),
        ]);
        let tx = sql::begin(rb).await?;
        let result = async {
            tx.exec("PRAGMA secure_delete = ON", vec![]).await?;
            let changed = tx
                .exec(
                    "UPDATE knowledge_vector_cache SET hnsw_graph=?7, hnsw_digest=?8
             WHERE paper_id=?1 AND model_key=?2 AND content_key=?3
               AND dimension=?4 AND chunk_count=?5 AND vectors=?6",
                    args,
                )
                .await?;
            if changed.rows_affected != 1 {
                return Err(KnowledgeError::Invalid);
            }
            Ok(())
        }
        .await;
        sql::finish(&tx, result).await?;
    }
    Ok((index, digest))
}

impl Paper {
    pub(super) fn validate(&self, payload_bytes: usize) -> Result<(), KnowledgeError> {
        if !(1..=MAX_CHUNKS).contains(&self.count)
            || !(1..=4096).contains(&self.dim)
            || self.count * self.dim > MAX_VALUES
            || payload_bytes != self.count * self.dim * 4
        {
            return Err(KnowledgeError::Invalid);
        }
        Ok(())
    }
}

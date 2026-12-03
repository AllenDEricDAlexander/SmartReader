use crate::{db::DatabaseState, knowledge_vectors::KnowledgeError};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use tauri::State;

const MAX_PAPERS: usize = 20_000;
const MAX_ENTITIES: usize = 1000;
const MAX_EDGES: usize = 1000;
const MAX_MEMBERS: usize = 16;
const MAX_GRAPH_EDGES: usize = 20_000;
const MAX_GRAPH_VALUES: usize = 8 * 1024 * 1024;
const MAX_RESULT: usize = 64;
const ENTITY_TYPES: &[&str] = &[
    "method", "dataset", "metric", "task", "concept", "author", "other",
];

// A status is current only while its paper is public, included and still has
// chunks with the same content fingerprint. Each returned edge additionally
// joins its exact paper, page and child chunk.
const LIVE_PAPERS: &str = "
    WITH eligible AS MATERIALIZED (
      SELECT s.* FROM kg_paper_status s
      JOIN json_each((SELECT data_json FROM research_library_state WHERE id = 1), '$.papers') p
        ON json_extract(p.value, '$.id') = s.paper_id
      WHERE json_extract(p.value, '$.kind') = 'plain'
        AND coalesce(json_extract(p.value, '$.paper.knowledgeExcluded'), 0) = 0
        AND (?1 IS NULL OR s.paper_id IN (SELECT value FROM json_each(?1)))
        AND EXISTS(SELECT 1 FROM knowledge_chunks c WHERE c.paper_id = s.paper_id AND c.content_key = s.content_key)
    ), live_edges AS NOT MATERIALIZED (
      SELECT e.id, e.paper_id, e.edge_kind, s.embedding_key
      FROM kg_hyperedges e JOIN eligible s ON s.paper_id = e.paper_id
      JOIN knowledge_chunks c ON c.paper_id = e.paper_id AND c.chunk_id = e.chunk_id
        AND c.page = e.page AND c.content_key = s.content_key
      WHERE s.status = 'ready'
    )";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperGraph {
    paper_id: String,
    content_key: String,
    model_key: String,
    embedding_key: Option<String>,
    status: String,
    entities: Vec<EntityInput>,
    hyperedges: Vec<EdgeInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntityInput {
    name: String,
    entity_type: String,
    description: String,
    embedding: Option<Vec<f32>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdgeInput {
    page: usize,
    chunk_id: String,
    summary: String,
    edge_kind: String,
    weight: f64,
    embedding: Option<Vec<f32>>,
    members: Vec<MemberInput>,
}

#[derive(Deserialize)]
struct MemberInput {
    entity: String,
    role: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphScope {
    query_vector: Option<Vec<f32>>,
    embedding_key: Option<String>,
    query_terms: Vec<String>,
    paper_ids: Vec<String>,
    max_hops: usize,
    entity_limit: usize,
    hyperedge_limit: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewScope {
    paper_ids: Vec<String>,
    entity_type: Option<String>,
    query: Option<String>,
    entity_id: Option<String>,
    offset: usize,
    limit: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityResult {
    id: String,
    name: String,
    normalized_name: String,
    entity_type: String,
    description: String,
    paper_count: usize,
    score: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MemberResult {
    id: String,
    name: String,
    entity_type: String,
    role: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeResult {
    id: String,
    paper_id: String,
    page: usize,
    chunk_id: String,
    summary: String,
    edge_kind: String,
    weight: f64,
    score: f64,
    member_entities: Vec<MemberResult>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    entities: Vec<EntityResult>,
    hyperedges: Vec<EdgeResult>,
    chunk_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewResult {
    entities: Vec<EntityResult>,
    hyperedges: Vec<EdgeResult>,
    total: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PaperStatus {
    paper_id: String,
    content_key: String,
    model_key: String,
    status: String,
    entity_count: usize,
    hyperedge_count: usize,
    updated_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphStats {
    indexed_paper_count: usize,
    entity_count: usize,
    hyperedge_count: usize,
    hyper_count: usize,
    binary_count: usize,
    papers: Vec<PaperStatus>,
}

fn hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_ids(ids: &[String]) -> Result<(), KnowledgeError> {
    let mut unique = HashSet::new();
    if ids.len() > MAX_PAPERS || ids.iter().any(|id| !hash(id) || !unique.insert(id)) {
        return Err(KnowledgeError::Invalid);
    }
    Ok(())
}

fn bounded_text(text: &str, max: usize, empty: bool) -> bool {
    text.len() <= max && (empty || !text.trim().is_empty()) && !text.contains('\0')
}

fn normalize(name: &str) -> String {
    // Fold width for ASCII names without weakening case-sensitive file identities.
    let folded: String = name
        .chars()
        .map(|ch| match ch {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(ch as u32 - 0xfee0).unwrap_or(ch),
            _ => ch,
        })
        .collect();
    folded
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn validate_vector(vector: &[f32]) -> bool {
    (1..=4096).contains(&vector.len())
        && vector.iter().all(|value| value.is_finite())
        && vector.iter().any(|value| *value != 0.0)
}

fn vector_blob(vector: &[f32]) -> Vec<u8> {
    vector
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect()
}

fn json_ids(ids: &[String]) -> Result<String, KnowledgeError> {
    serde_json::to_string(ids).map_err(|_| KnowledgeError::Invalid)
}

fn validate_batch(batch: &PaperGraph) -> Result<BTreeMap<String, &EntityInput>, KnowledgeError> {
    if !hash(&batch.paper_id)
        || !hash(&batch.content_key)
        || !hash(&batch.model_key)
        || batch.embedding_key.as_ref().is_some_and(|key| !hash(key))
        || !matches!(batch.status.as_str(), "ready" | "error")
        || batch.entities.len() > MAX_ENTITIES
        || batch.hyperedges.len() > MAX_EDGES
        || (batch.status == "error" && (!batch.entities.is_empty() || !batch.hyperedges.is_empty()))
    {
        return Err(KnowledgeError::Invalid);
    }
    let mut entities = BTreeMap::new();
    for entity in &batch.entities {
        if !bounded_text(&entity.name, 240, false)
            || !bounded_text(&entity.description, 2048, true)
            || !ENTITY_TYPES.contains(&entity.entity_type.as_str())
        {
            return Err(KnowledgeError::Invalid);
        }
        let key = normalize(&entity.name);
        entities.entry(key).or_insert(entity);
    }
    for edge in &batch.hyperedges {
        let mut members = HashSet::new();
        if !(1..=1_000_000).contains(&edge.page)
            || !bounded_text(&edge.chunk_id, 80, false)
            || !bounded_text(&edge.summary, 4096, false)
            || !(0.0..=1.0).contains(&edge.weight)
            || !(2..=MAX_MEMBERS).contains(&edge.members.len())
            || !matches!(
                (edge.edge_kind.as_str(), edge.members.len()),
                ("binary", 2) | ("hyper", 3..=MAX_MEMBERS)
            )
            || edge.members.iter().any(|member| {
                let normalized = normalize(&member.entity);
                !bounded_text(&member.entity, 240, false)
                    || !bounded_text(&member.role, 120, true)
                    || !entities.contains_key(&normalized)
                    || !members.insert(normalized)
            })
        {
            return Err(KnowledgeError::Invalid);
        }
    }
    let mut dimension = None;
    let mut values = 0usize;
    for vector in batch
        .entities
        .iter()
        .filter_map(|entity| entity.embedding.as_ref())
        .chain(
            batch
                .hyperedges
                .iter()
                .filter_map(|edge| edge.embedding.as_ref()),
        )
    {
        if batch.embedding_key.is_none()
            || !validate_vector(vector)
            || *dimension.get_or_insert(vector.len()) != vector.len()
        {
            return Err(KnowledgeError::Invalid);
        }
        values += vector.len();
        if values > MAX_GRAPH_VALUES {
            return Err(KnowledgeError::Invalid);
        }
    }
    Ok(entities)
}

fn remove_papers(db: &Connection, ids: &str) -> rusqlite::Result<()> {
    // Explicit child deletes also keep temporary migration/QA connections that
    // do not enable foreign keys consistent.
    db.execute(
        "DELETE FROM kg_hyperedge_members WHERE hyperedge_id IN (
        SELECT id FROM kg_hyperedges WHERE paper_id IN (SELECT value FROM json_each(?1)))",
        [ids],
    )?;
    db.execute(
        "DELETE FROM kg_hyperedges WHERE paper_id IN (SELECT value FROM json_each(?1))",
        [ids],
    )?;
    db.execute(
        "DELETE FROM kg_paper_status WHERE paper_id IN (SELECT value FROM json_each(?1))",
        [ids],
    )?;
    Ok(())
}

fn public_paper(db: &Connection, id: &str) -> Result<bool, KnowledgeError> {
    Ok(db.query_row(
        "SELECT EXISTS(
        SELECT 1 FROM research_library_state, json_each(data_json, '$.papers')
        WHERE json_extract(value, '$.id') = ?1 AND json_extract(value, '$.kind') = 'plain'
          AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0)",
        [id],
        |row| row.get(0),
    )?)
}

pub(crate) fn save_graph(db: &mut Connection, batch: PaperGraph) -> Result<(), KnowledgeError> {
    let entities = validate_batch(&batch)?;
    db.execute_batch("PRAGMA secure_delete = ON")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !public_paper(&tx, &batch.paper_id)? {
        return Err(KnowledgeError::Locked);
    }
    let current: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM knowledge_chunks
        WHERE paper_id = ?1 AND content_key = ?2)",
        params![batch.paper_id, batch.content_key],
        |row| row.get(0),
    )?;
    if !current {
        return Err(KnowledgeError::Invalid);
    }
    // Validate the exact origin of every relation before replacing any rows.
    {
        let mut chunk = tx.prepare(
            "SELECT EXISTS(SELECT 1 FROM knowledge_chunks
            WHERE paper_id = ?1 AND chunk_id = ?2 AND page = ?3 AND content_key = ?4)",
        )?;
        for edge in &batch.hyperedges {
            let matches: bool = chunk.query_row(
                params![batch.paper_id, edge.chunk_id, edge.page, batch.content_key],
                |row| row.get(0),
            )?;
            if !matches {
                return Err(KnowledgeError::Invalid);
            }
        }
    }
    remove_papers(&tx, &json_ids(std::slice::from_ref(&batch.paper_id))?)?;
    tx.execute("INSERT INTO kg_paper_status (paper_id, content_key, model_key, embedding_key, status, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        params![batch.paper_id, batch.content_key, batch.model_key, batch.embedding_key, batch.status])?;

    let mut inserted_entities = HashMap::new();
    let mut seen_edges = HashSet::new();
    for edge in &batch.hyperedges {
        let mut member_keys: Vec<_> = edge
            .members
            .iter()
            .map(|member| normalize(&member.entity))
            .collect();
        member_keys.sort();
        if !seen_edges.insert((&edge.chunk_id, normalize(&edge.summary), member_keys)) {
            continue;
        }
        tx.execute(
            "INSERT INTO kg_hyperedges(paper_id,page,chunk_id,summary,edge_kind,weight,embedding)
            VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                batch.paper_id,
                edge.page,
                edge.chunk_id,
                edge.summary.trim(),
                edge.edge_kind,
                edge.weight,
                edge.embedding.as_deref().map(vector_blob)
            ],
        )?;
        let edge_id = tx.last_insert_rowid();
        for member in &edge.members {
            let normalized = normalize(&member.entity);
            if let Some(id) = inserted_entities.get(&normalized) {
                tx.execute("INSERT INTO kg_hyperedge_members(hyperedge_id,entity_id,role) VALUES (?1,?2,?3)",
                    params![edge_id, id, member.role.trim()])?;
                continue;
            }
            let entity = entities[&normalized];
            // Cross-paper rows contain only the canonical identity and count.
            // Descriptions/embeddings always remain attributable to a paper.
            tx.execute(
                "INSERT INTO kg_entities(name,normalized_name,entity_type)
                VALUES (?1,?1,'other') ON CONFLICT(normalized_name) DO NOTHING",
                [&normalized],
            )?;
            let id: i64 = tx.query_row(
                "SELECT id FROM kg_entities WHERE normalized_name = ?1",
                [&normalized],
                |row| row.get(0),
            )?;
            tx.execute("INSERT INTO kg_hyperedge_members(hyperedge_id,entity_id,role,mention_name,mention_type,mention_description,mention_embedding)
                VALUES (?1,?2,?3,?4,?5,?6,?7)", params![edge_id, id, member.role.trim(), entity.name.trim(), entity.entity_type,
                entity.description.trim(), entity.embedding.as_deref().map(vector_blob)])?;
            inserted_entities.insert(normalized, id);
        }
    }
    tx.execute(
        "UPDATE kg_paper_status SET entity_count=?2, hyperedge_count=?3 WHERE paper_id=?1",
        params![batch.paper_id, inserted_entities.len(), seen_edges.len()],
    )?;
    refresh_derived(&tx)?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn delete_graphs(db: &mut Connection, ids: Vec<String>) -> Result<(), KnowledgeError> {
    validate_ids(&ids)?;
    if ids.is_empty() {
        return Ok(());
    }
    db.execute_batch("PRAGMA secure_delete = ON")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    remove_papers(&tx, &json_ids(&ids)?)?;
    refresh_derived(&tx)?;
    tx.commit()?;
    Ok(())
}

/// Called in the same transaction as the library snapshot and chunk cleanup.
pub(crate) fn prune_graphs(db: &Connection) -> rusqlite::Result<()> {
    let stale: String = db.query_row(
        &format!(
            "{LIVE_PAPERS} SELECT json_group_array(paper_id) FROM kg_paper_status
         WHERE paper_id NOT IN (SELECT paper_id FROM eligible)"
        ),
        [Option::<String>::None],
        |row| row.get(0),
    )?;
    if stale != "[]" {
        remove_papers(db, &stale)?;
        refresh_derived(db)?;
    }
    Ok(())
}

/// A snapshot edit can change the text before the webview rebuilds FTS. Drop
/// the old chunk fingerprint in that same transaction, including when a paper
/// has chunks and its initial graph save is still queued.
pub(crate) fn invalidate_changed_sources(
    db: &Connection,
    data: &serde_json::Value,
) -> rusqlite::Result<()> {
    let current: HashMap<&str, &serde_json::Value> = data["papers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|paper| paper["kind"] == "plain")
        .filter_map(|record| Some((record["id"].as_str()?, record.get("paper")?)))
        .collect();
    if current.is_empty() {
        return Ok(());
    }
    let mut statement = db.prepare(
        "SELECT json_extract(p.value, '$.id'), json_extract(p.value, '$.paper')
        FROM research_library_state l JOIN json_each(l.data_json, '$.papers') p
        WHERE l.id=1 AND json_extract(p.value, '$.kind')='plain'
          AND EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.paper_id=json_extract(p.value, '$.id'))",
    )?;
    let mut rows = statement.query([])?;
    let mut changed = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let Some(latest) = current.get(id.as_str()) else {
            continue;
        };
        let Some(old) = row.get::<_, Option<String>>(1)? else {
            continue;
        };
        let previous: serde_json::Value = serde_json::from_str(&old).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                1,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
        if previous["pages"] != latest["pages"]
            || previous["fileName"] != latest["fileName"]
            || previous["metadata"]["title"] != latest["metadata"]["title"]
            || previous["metadata"]["abstract"] != latest["metadata"]["abstract"]
        {
            changed.push(id);
        }
    }
    if !changed.is_empty() {
        let ids = serde_json::to_string(&changed)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        db.execute("DELETE FROM knowledge_vector_cache WHERE paper_id IN (SELECT value FROM json_each(?1))", [&ids])?;
        db.execute(
            "DELETE FROM knowledge_chunks WHERE paper_id IN (SELECT value FROM json_each(?1))",
            [&ids],
        )?;
    }
    Ok(())
}

fn refresh_derived(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("
        DELETE FROM kg_community_entities;
        DELETE FROM kg_communities;
        DELETE FROM kg_entities WHERE NOT EXISTS (
            SELECT 1 FROM kg_hyperedge_members m WHERE m.entity_id = kg_entities.id);
        UPDATE kg_entities SET
          paper_count = (SELECT count(DISTINCT e.paper_id) FROM kg_hyperedge_members m
             JOIN kg_hyperedges e ON e.id = m.hyperedge_id WHERE m.entity_id = kg_entities.id),
          entity_type = coalesce((SELECT m.mention_type FROM kg_hyperedge_members m
             WHERE m.entity_id = kg_entities.id AND m.mention_type IS NOT NULL ORDER BY m.hyperedge_id LIMIT 1), 'other');
    ")?;

    // Deterministic, bounded Label Propagation over incident edges. Each edge
    // contributes equally across its members, to avoid giant relations
    // swallowing a neighborhood into an unrelated community.
    let mut edges = BTreeMap::<i64, Vec<i64>>::new();
    let mut incident = BTreeMap::<i64, Vec<i64>>::new();
    let mut statement = db.prepare(&format!(
        "{LIVE_PAPERS}
        SELECT m.hyperedge_id, m.entity_id FROM kg_hyperedge_members m
        JOIN live_edges e ON e.id = m.hyperedge_id
        ORDER BY m.hyperedge_id, m.entity_id LIMIT 40000"
    ))?;
    let mut rows = statement.query([Option::<String>::None])?;
    while let Some(row) = rows.next()? {
        let edge = row.get::<_, i64>(0)?;
        let entity = row.get::<_, i64>(1)?;
        edges.entry(edge).or_default().push(entity);
        incident.entry(entity).or_default().push(edge);
    }
    let mut labels: BTreeMap<i64, i64> = incident.keys().map(|id| (*id, *id)).collect();
    for _ in 0..8 {
        let mut changes = false;
        for (&entity, related) in &incident {
            let mut votes = BTreeMap::<i64, f64>::new();
            for edge in related {
                let members = &edges[edge];
                let weight = 1.0 / members.len() as f64;
                for neighbor in members.iter().filter(|&&id| id != entity) {
                    *votes.entry(labels[neighbor]).or_default() += weight;
                }
            }
            if let Some((label, _)) = votes
                .into_iter()
                .max_by(|a, b| a.1.total_cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
            {
                if labels[&entity] != label {
                    labels.insert(entity, label);
                    changes = true;
                }
            }
        }
        if !changes {
            break;
        }
    }
    let mut groups = BTreeMap::<i64, Vec<i64>>::new();
    for (entity, label) in labels {
        groups.entry(label).or_default().push(entity);
    }
    let mut community = db.prepare(
        "INSERT INTO kg_communities(id,level,title,summary)
        SELECT ?1, 0, name, ?2 FROM kg_entities WHERE id = ?1",
    )?;
    let mut link =
        db.prepare("INSERT INTO kg_community_entities(community_id,entity_id) VALUES (?1,?2)")?;
    for (label, members) in groups.into_iter().filter(|(_, members)| members.len() > 1) {
        community.execute(params![label, format!("{} 个关联实体", members.len())])?;
        for member in members {
            link.execute(params![label, member])?;
        }
    }
    Ok(())
}

pub(crate) fn graph_stats(
    db: &Connection,
    ids: Option<Vec<String>>,
) -> Result<GraphStats, KnowledgeError> {
    if let Some(ids) = &ids {
        validate_ids(ids)?;
    }
    let scope = ids.as_deref().map(json_ids).transpose()?;
    let tx = db.unchecked_transaction()?;
    let (indexed_paper_count, entity_count, hyperedge_count, hyper_count, binary_count) = tx.query_row(&format!(
        "{LIVE_PAPERS} SELECT
         (SELECT count(*) FROM eligible WHERE status='ready'),
         (SELECT count(DISTINCT m.entity_id) FROM kg_hyperedge_members m JOIN live_edges e ON e.id=m.hyperedge_id),
         count(*), count(CASE WHEN edge_kind='hyper' THEN 1 END), count(CASE WHEN edge_kind='binary' THEN 1 END)
         FROM live_edges"), [&scope], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)))?;
    let papers = {
        let mut query = tx.prepare(&format!("{LIVE_PAPERS}
            SELECT paper_id, content_key, model_key, status, entity_count, hyperedge_count, updated_at
            FROM eligible ORDER BY paper_id LIMIT 20000"))?;
        let rows = query.query_map([&scope], |row| {
            Ok(PaperStatus {
                paper_id: row.get(0)?,
                content_key: row.get(1)?,
                model_key: row.get(2)?,
                status: row.get(3)?,
                entity_count: row.get(4)?,
                hyperedge_count: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    tx.commit()?;
    Ok(GraphStats {
        indexed_paper_count,
        entity_count,
        hyperedge_count,
        hyper_count,
        binary_count,
        papers,
    })
}

#[derive(Default)]
struct ScopeGraph {
    entities: BTreeMap<i64, Entity>,
    edges: BTreeMap<i64, Edge>,
}

struct Entity {
    normalized_name: String,
    papers: BTreeMap<String, Mention>,
    edges: Vec<i64>,
}

struct Mention {
    name: String,
    entity_type: String,
    description: String,
    semantic: f64,
}

struct Edge {
    paper_id: String,
    page: usize,
    chunk_id: String,
    summary: String,
    edge_kind: String,
    weight: f64,
    semantic: f64,
    members: Vec<(i64, String)>,
}

fn cosine(embedding: Option<&[u8]>, query: &[f32]) -> f64 {
    let Some(blob) = embedding.filter(|blob| !query.is_empty() && blob.len() == query.len() * 4)
    else {
        return 0.0;
    };
    let mut dot = 0.0;
    let mut buffer_norm = 0.0;
    let mut query_norm = 0.0;
    for (bytes, &value) in blob.chunks_exact(4).zip(query) {
        let value = f64::from(value);
        let stored = f64::from(f32::from_le_bytes(bytes.try_into().unwrap()));
        if !stored.is_finite() {
            return 0.0;
        }
        dot += value * stored;
        buffer_norm += stored.powi(2);
        query_norm += value.powi(2);
    }
    let similarity = dot / (buffer_norm * query_norm).sqrt();
    if similarity.is_finite() && similarity >= 0.15 {
        similarity.min(1.0)
    } else {
        0.0
    }
}

fn optional_blob(value: rusqlite::types::ValueRef<'_>) -> Option<&[u8]> {
    value.as_blob().ok()
}

fn load_scope(
    db: &Connection,
    ids: &[String],
    embedding_key: Option<&str>,
    query: &[f32],
) -> Result<ScopeGraph, KnowledgeError> {
    let mut graph = ScopeGraph::default();
    if ids.is_empty() {
        return Ok(graph);
    }
    let scope = json_ids(ids)?;
    let tx = db.unchecked_transaction()?;
    let count: usize = tx.query_row(
        &format!(
            "{LIVE_PAPERS}
        SELECT count(*) FROM (SELECT 1 FROM live_edges LIMIT ?2)"
        ),
        params![scope, MAX_GRAPH_EDGES + 1],
        |row| row.get(0),
    )?;
    // Preserve the requested scope intact. The caller can use its standard
    // retrieval path when this graph exceeds the native memory budget.
    if count > MAX_GRAPH_EDGES {
        return Err(KnowledgeError::Invalid);
    }
    let mut statement = tx.prepare(&format!(
        "{LIVE_PAPERS}
      SELECT e.id,e.paper_id,e.page,e.chunk_id,e.summary,e.edge_kind,e.weight,
         CASE WHEN b.embedding_key=?2 THEN e.embedding END,
         m.entity_id,m.role,n.normalized_name,m.mention_name,m.mention_type,m.mention_description,
         CASE WHEN b.embedding_key=?2 THEN m.mention_embedding END
      FROM live_edges b JOIN kg_hyperedges e ON e.id=b.id
      JOIN kg_hyperedge_members m ON m.hyperedge_id=b.id
      JOIN kg_entities n ON n.id=m.entity_id
      ORDER BY b.id,m.entity_id"
    ))?;
    let mut rows = statement.query(params![scope, embedding_key])?;
    let mut last_id = None;
    let mut current_paper = String::new();
    while let Some(row) = rows.next()? {
        let edge_id: i64 = row.get(0)?;
        if last_id != Some(edge_id) {
            current_paper = row.get(1)?;
            graph.edges.insert(
                edge_id,
                Edge {
                    paper_id: current_paper.clone(),
                    page: row.get(2)?,
                    chunk_id: row.get(3)?,
                    summary: row.get(4)?,
                    edge_kind: row.get(5)?,
                    weight: row.get(6)?,
                    semantic: cosine(optional_blob(row.get_ref(7)?), query),
                    members: Vec::new(),
                },
            );
            last_id = Some(edge_id);
        }
        let entity_id: i64 = row.get(8)?;
        graph
            .edges
            .get_mut(&edge_id)
            .unwrap()
            .members
            .push((entity_id, row.get(9)?));
        let entity = match graph.entities.entry(entity_id) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => entry.insert(Entity {
                normalized_name: row.get(10)?,
                papers: BTreeMap::new(),
                edges: Vec::new(),
            }),
        };
        entity.edges.push(edge_id);
        if let Some(name) = row.get::<_, Option<String>>(11)? {
            entity.papers.insert(
                current_paper.clone(),
                Mention {
                    name,
                    entity_type: row.get(12)?,
                    description: row.get(13)?,
                    semantic: cosine(optional_blob(row.get_ref(14)?), query),
                },
            );
        }
    }
    drop(rows);
    drop(statement);
    tx.commit()?;
    Ok(graph)
}

impl ScopeGraph {
    fn entity(&self, id: i64, score: f64) -> EntityResult {
        self.entity_with_mention(id, score, |_| true)
    }

    fn entity_with_mention(
        &self,
        id: i64,
        score: f64,
        matching: impl Fn(&Mention) -> bool,
    ) -> EntityResult {
        let node = &self.entities[&id];
        let available = node
            .papers
            .values()
            .filter(|mention| matching(mention))
            .max_by(|a, b| {
                a.semantic
                    .total_cmp(&b.semantic)
                    .then_with(|| b.name.cmp(&a.name))
            });
        EntityResult {
            id: id.to_string(),
            normalized_name: node.normalized_name.clone(),
            name: available
                .map_or(&node.normalized_name, |mention| &mention.name)
                .clone(),
            entity_type: available
                .map_or("other", |mention| &mention.entity_type)
                .into(),
            description: available.map_or("", |mention| &mention.description).into(),
            paper_count: node.papers.len(),
            score,
        }
    }

    fn edge(&self, id: i64, score: f64) -> EdgeResult {
        let edge = &self.edges[&id];
        let member_entities = edge
            .members
            .iter()
            .map(|(entity, role)| {
                let node = &self.entities[entity];
                let mention = node.papers.get(&edge.paper_id);
                MemberResult {
                    id: entity.to_string(),
                    name: mention
                        .map_or(&node.normalized_name, |mention| &mention.name)
                        .clone(),
                    entity_type: mention
                        .map_or("other", |mention| &mention.entity_type)
                        .into(),
                    role: role.clone(),
                }
            })
            .collect();
        EdgeResult {
            id: id.to_string(),
            paper_id: edge.paper_id.clone(),
            page: edge.page,
            chunk_id: edge.chunk_id.clone(),
            summary: edge.summary.clone(),
            edge_kind: edge.edge_kind.clone(),
            weight: edge.weight,
            score,
            member_entities,
        }
    }
}

fn lexical(value: &str, terms: &[String]) -> f64 {
    if terms.is_empty() {
        return 0.0;
    }
    let normalized = normalize(value);
    if terms.iter().any(|term| term == &normalized) {
        return 1.0;
    }
    let matches = terms
        .iter()
        .filter(|term| normalized.contains(term.as_str()))
        .count();
    if matches == 0 {
        0.0
    } else {
        0.6 + 0.3 * matches as f64 / terms.len() as f64
    }
}

fn degree_weight(degree: usize) -> f64 {
    1.0 / (2.0 + degree as f64).log2()
}

fn combine(semantic: f64, lexical: f64) -> f64 {
    0.75 * semantic.max(lexical) + 0.25 * semantic.min(lexical)
}

fn best(scores: &mut BTreeMap<i64, f64>, id: i64, score: f64) {
    if score > 0.0 {
        scores
            .entry(id)
            .and_modify(|previous| *previous = previous.max(score))
            .or_insert(score);
    }
}

fn top(scores: BTreeMap<i64, f64>, limit: usize) -> Vec<(i64, f64)> {
    let mut values: Vec<_> = scores.into_iter().collect();
    values.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    values.truncate(limit);
    values
}

pub(crate) fn search_graph(
    db: &Connection,
    scope: GraphScope,
) -> Result<SearchResult, KnowledgeError> {
    validate_ids(&scope.paper_ids)?;
    if !(1..=2).contains(&scope.max_hops)
        || !(1..=MAX_RESULT).contains(&scope.entity_limit)
        || !(1..=MAX_RESULT).contains(&scope.hyperedge_limit)
        || scope.query_terms.len() > 32
        || scope
            .query_terms
            .iter()
            .any(|term| !bounded_text(term, 160, false))
        || scope.embedding_key.as_ref().is_some_and(|key| !hash(key))
        || scope
            .query_vector
            .as_ref()
            .is_some_and(|vector| !validate_vector(vector) || scope.embedding_key.is_none())
    {
        return Err(KnowledgeError::Invalid);
    }
    let terms: Vec<_> = scope
        .query_terms
        .iter()
        .map(|term| normalize(term))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let graph = load_scope(
        db,
        &scope.paper_ids,
        scope.embedding_key.as_deref(),
        scope.query_vector.as_deref().unwrap_or(&[]),
    )?;
    let mut frontier = BTreeMap::new();
    let mut edge_frontier = BTreeMap::new();
    for (&id, entity) in &graph.entities {
        let semantic = entity
            .papers
            .values()
            .map(|mention| mention.semantic)
            .fold(0.0, f64::max);
        best(
            &mut frontier,
            id,
            combine(semantic, lexical(&entity.normalized_name, &terms)),
        );
    }
    for (&id, edge) in &graph.edges {
        best(
            &mut edge_frontier,
            id,
            combine(edge.semantic, lexical(&edge.summary, &terms)) * (0.75 + 0.25 * edge.weight),
        );
    }

    let mut entity_scores = frontier
        .iter()
        .map(|(&id, &score)| (id, score * degree_weight(graph.entities[&id].edges.len())))
        .collect();
    let mut edge_scores = edge_frontier.clone();
    for _ in 0..scope.max_hops {
        // A hop goes from a seed entity through a relation to its other members.
        // Use the strongest degree-normalized evidence, then reward coverage.
        let mut support = BTreeMap::<i64, (f64, usize)>::new();
        for (&id, &score) in &frontier {
            for &edge in &graph.entities[&id].edges {
                let candidate = support.entry(edge).or_default();
                candidate.0 = candidate
                    .0
                    .max(score * degree_weight(graph.entities[&id].edges.len()));
                candidate.1 += 1;
            }
        }
        for (id, (strength, count)) in support {
            let edge = &graph.edges[&id];
            let coverage = count as f64 / edge.members.len() as f64;
            best(
                &mut edge_frontier,
                id,
                strength * (0.75 + 0.25 * coverage) * (0.75 + 0.25 * edge.weight),
            );
        }
        let mut next = BTreeMap::new();
        for (id, score) in std::mem::take(&mut edge_frontier) {
            best(&mut edge_scores, id, score);
            let edge = &graph.edges[&id];
            for (member, _) in &edge.members {
                best(
                    &mut next,
                    *member,
                    score * degree_weight(edge.members.len()),
                );
                best(
                    &mut entity_scores,
                    *member,
                    score * degree_weight(edge.members.len()),
                );
            }
        }
        frontier = next;
    }
    let entities = top(entity_scores, scope.entity_limit)
        .into_iter()
        .map(|(id, score)| graph.entity(id, score))
        .collect();
    let hyperedges: Vec<_> = top(edge_scores, scope.hyperedge_limit)
        .into_iter()
        .map(|(id, score)| graph.edge(id, score))
        .collect();
    let mut seen = HashSet::new();
    let chunk_ids = hyperedges
        .iter()
        .filter_map(|edge| seen.insert(&edge.chunk_id).then(|| edge.chunk_id.clone()))
        .collect();
    Ok(SearchResult {
        entities,
        hyperedges,
        chunk_ids,
    })
}

pub(crate) fn overview_graph(
    db: &Connection,
    scope: OverviewScope,
) -> Result<OverviewResult, KnowledgeError> {
    validate_ids(&scope.paper_ids)?;
    if !(1..=MAX_RESULT).contains(&scope.limit)
        || scope.offset > MAX_GRAPH_EDGES
        || scope
            .query
            .as_ref()
            .is_some_and(|query| !bounded_text(query, 240, true))
        || scope
            .entity_type
            .as_ref()
            .is_some_and(|kind| !ENTITY_TYPES.contains(&kind.as_str()))
        || scope
            .entity_id
            .as_ref()
            .is_some_and(|id| id.parse::<i64>().map_or(true, |id| id <= 0))
    {
        return Err(KnowledgeError::Invalid);
    }
    let graph = load_scope(db, &scope.paper_ids, None, &[])?;
    let term = normalize(scope.query.as_deref().unwrap_or_default());
    let matches_mention = |entity: &Entity, mention: &Mention| {
        scope
            .entity_type
            .as_ref()
            .is_none_or(|kind| kind == &mention.entity_type)
            && (term.is_empty()
                || entity.normalized_name.contains(&term)
                || normalize(&mention.description).contains(&term))
    };
    let matches = |entity: &Entity| {
        entity
            .papers
            .values()
            .any(|mention| matches_mention(entity, mention))
    };
    let project = |id: i64, entity: &Entity| {
        graph.entity_with_mention(id, 0.0, |mention| matches_mention(entity, mention))
    };
    if let Some(id) = scope.entity_id.and_then(|id| id.parse::<i64>().ok()) {
        let entity = graph.entities.get(&id).filter(|entity| matches(entity));
        let total = entity.map_or(0, |entity| entity.edges.len());
        let entities = entity
            .map(|entity| project(id, entity))
            .into_iter()
            .collect();
        let hyperedges = entity
            .into_iter()
            .flat_map(|entity| entity.edges.iter())
            .skip(scope.offset)
            .take(scope.limit)
            .map(|id| graph.edge(*id, 0.0))
            .collect();
        return Ok(OverviewResult {
            entities,
            hyperedges,
            total,
        });
    }
    let mut found: Vec<_> = graph
        .entities
        .iter()
        .filter(|(_, entity)| matches(entity))
        .collect();
    found.sort_by(|a, b| {
        b.1.papers
            .len()
            .cmp(&a.1.papers.len())
            .then_with(|| b.1.edges.len().cmp(&a.1.edges.len()))
            .then_with(|| a.0.cmp(b.0))
    });
    let total = found.len();
    let page: Vec<_> = found
        .into_iter()
        .skip(scope.offset)
        .take(scope.limit)
        .collect();
    let entities = page
        .iter()
        .map(|(id, entity)| project(**id, entity))
        .collect();
    let mut seen = HashSet::new();
    let hyperedges = page
        .into_iter()
        .flat_map(|(_, entity)| &entity.edges)
        .filter(|id| seen.insert(**id))
        .take(scope.limit)
        .map(|id| graph.edge(*id, 0.0))
        .collect();
    Ok(OverviewResult {
        entities,
        hyperedges,
        total,
    })
}

#[tauri::command]
pub fn save_paper_hypergraph(
    batch: PaperGraph,
    database: State<'_, DatabaseState>,
) -> Result<(), KnowledgeError> {
    let mut db = database
        .connection
        .lock()
        .map_err(|_| KnowledgeError::Storage)?;
    save_graph(&mut db, batch)
}

#[tauri::command]
pub fn delete_paper_hypergraph(
    paper_ids: Vec<String>,
    database: State<'_, DatabaseState>,
) -> Result<(), KnowledgeError> {
    let mut db = database
        .connection
        .lock()
        .map_err(|_| KnowledgeError::Storage)?;
    delete_graphs(&mut db, paper_ids)
}

#[tauri::command]
pub fn get_hypergraph_stats(
    paper_ids: Option<Vec<String>>,
    database: State<'_, DatabaseState>,
) -> Result<GraphStats, KnowledgeError> {
    let db = database
        .connection
        .lock()
        .map_err(|_| KnowledgeError::Storage)?;
    graph_stats(&db, paper_ids)
}

#[tauri::command]
pub fn search_hypergraph_scope(
    scope: GraphScope,
    database: State<'_, DatabaseState>,
) -> Result<SearchResult, KnowledgeError> {
    let db = database
        .connection
        .lock()
        .map_err(|_| KnowledgeError::Storage)?;
    search_graph(&db, scope)
}

#[tauri::command]
pub fn list_hypergraph_overview(
    scope: OverviewScope,
    database: State<'_, DatabaseState>,
) -> Result<OverviewResult, KnowledgeError> {
    let db = database
        .connection
        .lock()
        .map_err(|_| KnowledgeError::Storage)?;
    overview_graph(&db, scope)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::apply_migrations;
    use crate::knowledge_vectors::save_chunks;
    use serde_json::{json, Value};

    fn id(value: char) -> String {
        value.to_string().repeat(64)
    }

    fn library(db: &Connection, records: Vec<Value>) {
        db.execute(
            "UPDATE research_library_state SET data_json=?1 WHERE id=1",
            [json!({"papers":records}).to_string()],
        )
        .unwrap();
    }

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        apply_migrations(&db).unwrap();
        library(
            &db,
            vec![
                json!({"id":id('a'),"kind":"plain"}),
                json!({"id":id('b'),"kind":"plain"}),
                json!({"id":id('d'),"kind":"encrypted"}),
                json!({"id":id('e'),"kind":"plain","paper":{"knowledgeExcluded":true}}),
            ],
        );
        db
    }

    fn seed_chunks(db: &mut Connection, paper: &str, content: &str, count: usize) {
        save_chunks(
            db,
            serde_json::from_value(json!({"paperId":paper, "contentKey":content,
            "chunks":(0..count).map(|i| json!({
                "chunkId":format!("{paper}:{i}"), "page":i+1, "title":"Research paper",
                "childText":"Source evidence", "parentText":"Prior text. Source evidence."
            })).collect::<Vec<_>>() }))
            .unwrap(),
        )
        .unwrap();
    }

    fn entity(name: &str, kind: &str, description: &str) -> Value {
        json!({"name":name,"entityType":kind,"description":description})
    }

    fn edge(paper: &str, index: usize, summary: &str, members: &[&str]) -> Value {
        json!({"chunkId":format!("{paper}:{index}"),"page":index+1,"summary":summary,
            "edgeKind":if members.len()>2 {"hyper"} else {"binary"},"weight":1,
            "members":members.iter().map(|name| json!({"entity":name,"role":"evidence"})).collect::<Vec<_>>()})
    }

    fn batch(paper: &str, entities: Vec<Value>, edges: Vec<Value>) -> PaperGraph {
        serde_json::from_value(
            json!({"paperId":paper,"modelKey":id('f'),"contentKey":id('c'),"embeddingKey":id('9'),
            "status":"ready","entities":entities,"hyperedges":edges}),
        )
        .unwrap()
    }

    fn scope(papers: Vec<String>, words: &[&str], hops: usize) -> GraphScope {
        GraphScope {
            query_vector: None,
            embedding_key: None,
            query_terms: words.iter().map(|term| (*term).into()).collect(),
            paper_ids: papers,
            max_hops: hops,
            entity_limit: 10,
            hyperedge_limit: 10,
        }
    }

    fn count(db: &Connection, sql: &str) -> usize {
        db.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn migration_010_creates_six_tables_and_gc_removes_unlinked_entities() {
        let mut db = database();
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name LIKE 'kg_%'"
            ),
            6
        );
        assert_eq!(
            count(
                &db,
                "SELECT count(*) FROM schema_migrations WHERE version='010_knowledge_hypergraph'"
            ),
            1
        );
        let a = id('a');
        let b = id('b');
        seed_chunks(&mut db, &a, &id('c'), 1);
        seed_chunks(&mut db, &b, &id('c'), 1);
        save_graph(
            &mut db,
            batch(
                &a,
                vec![
                    entity(" Shared   Name ", "concept", "A-only description"),
                    entity("Alpha", "method", "alpha"),
                ],
                vec![edge(&a, 0, "A-only summary", &["Shared Name", "Alpha"])],
            ),
        )
        .unwrap();
        save_graph(
            &mut db,
            batch(
                &b,
                vec![
                    entity("Ｓｈａｒｅｄ Name", "method", "B-only description"),
                    entity("Beta", "dataset", "beta"),
                ],
                vec![edge(&b, 0, "B-only summary", &["shared name", "Beta"])],
            ),
        )
        .unwrap();
        let all = graph_stats(&db, None).unwrap();
        let many_papers = (0..512)
            .map(|id| format!("{id:064x}"))
            .chain([b.clone()])
            .collect();
        assert_eq!(
            graph_stats(&db, Some(many_papers))
                .unwrap()
                .indexed_paper_count,
            1
        );
        assert_eq!(
            (
                all.indexed_paper_count,
                all.entity_count,
                all.hyperedge_count,
                all.binary_count
            ),
            (2, 3, 2, 2)
        );
        assert_eq!(
            count(
                &db,
                "SELECT paper_count FROM kg_entities WHERE normalized_name='shared name'"
            ),
            2
        );
        assert!(count(&db, "SELECT count(*) FROM kg_communities") > 0);
        let scoped = search_graph(&db, scope(vec![b.clone()], &["shared name"], 1)).unwrap();
        let shared = scoped
            .entities
            .iter()
            .find(|entry| entry.normalized_name == "shared name")
            .unwrap();
        assert_eq!(shared.description, "B-only description");
        assert_eq!(shared.paper_count, 1);
        assert_eq!(scoped.hyperedges[0].paper_id, b);

        delete_graphs(&mut db, vec![a]).unwrap();
        assert_eq!(count(&db, "SELECT count(*) FROM kg_entities"), 2);
        assert_eq!(
            count(
                &db,
                "SELECT paper_count FROM kg_entities WHERE normalized_name='shared name'"
            ),
            1
        );
        assert_eq!(count(&db,"SELECT count(*) FROM kg_hyperedge_members WHERE mention_description='A-only description'"),0);
        delete_graphs(&mut db, vec![b]).unwrap();
        assert_eq!(count(&db, "SELECT count(*) FROM kg_entities"), 0);
        assert_eq!(count(&db, "SELECT count(*) FROM kg_communities"), 0);
        assert_eq!(count(&db, "SELECT count(*) FROM kg_community_entities"), 0);
    }

    #[test]
    fn expands_two_hops_but_not_to_papers_outside_the_scope() {
        let mut db = database();
        let a = id('a');
        let b = id('b');
        seed_chunks(&mut db, &a, &id('c'), 2);
        seed_chunks(&mut db, &b, &id('c'), 1);
        save_graph(
            &mut db,
            batch(
                &a,
                vec![
                    entity("Seed", "concept", ""),
                    entity("Bridge", "method", ""),
                    entity("Target", "dataset", ""),
                    entity("Metric", "metric", ""),
                ],
                vec![
                    edge(&a, 0, "first link", &["Seed", "Bridge"]),
                    edge(&a, 1, "second link", &["Bridge", "Target", "Metric"]),
                ],
            ),
        )
        .unwrap();
        save_graph(
            &mut db,
            batch(
                &b,
                vec![
                    entity("Seed", "concept", "not in scope"),
                    entity("Other", "task", ""),
                ],
                vec![edge(&b, 0, "third link", &["Seed", "Other"])],
            ),
        )
        .unwrap();
        let one = search_graph(&db, scope(vec![a.clone()], &["Seed"], 1)).unwrap();
        let two = search_graph(&db, scope(vec![a.clone()], &["Seed"], 2)).unwrap();
        assert_eq!(one.chunk_ids, vec![format!("{a}:0")]);
        assert_eq!(two.chunk_ids, vec![format!("{a}:0"), format!("{a}:1")]);
        assert_eq!(two.hyperedges[1].member_entities.len(), 3);
        assert_eq!(two.hyperedges[1].page, 2);
        assert!(two
            .entities
            .iter()
            .all(|result| result.description != "not in scope"));

        let bridge = two
            .entities
            .iter()
            .find(|entry| entry.name == "Bridge")
            .unwrap()
            .id
            .clone();
        let page = overview_graph(
            &db,
            OverviewScope {
                paper_ids: vec![a],
                entity_type: Some("method".into()),
                query: None,
                entity_id: Some(bridge),
                offset: 1,
                limit: 1,
            },
        )
        .unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.hyperedges[0].summary, "second link");
    }

    #[test]
    fn caps_graph_expansion_from_a_high_degree_entity_and_respects_embedding_model_identity() {
        let mut db = database();
        let a = id('a');
        seed_chunks(&mut db, &a, &id('c'), 4);
        let mut one = entity("Seed one", "concept", "");
        one["embedding"] = json!([1, 0]);
        let mut two = entity("Seed two", "concept", "");
        two["embedding"] = json!([1, 0]);
        save_graph(
            &mut db,
            batch(
                &a,
                vec![
                    one,
                    two,
                    entity("A", "method", ""),
                    entity("B", "method", ""),
                    entity("C", "method", ""),
                    entity("D", "method", ""),
                ],
                vec![
                    edge(&a, 0, "degree three", &["Seed one", "A"]),
                    edge(&a, 1, "alternate", &["Seed one", "B"]),
                    edge(&a, 2, "additional", &["Seed one", "C"]),
                    edge(&a, 3, "degree one", &["Seed two", "D"]),
                ],
            ),
        )
        .unwrap();
        let vector_scope = |key: String| {
            let mut query = scope(vec![a.clone()], &[], 1);
            query.query_vector = Some(vec![1.0, 0.0]);
            query.embedding_key = Some(key);
            query
        };
        let nearest = search_graph(&db, vector_scope(id('9'))).unwrap();
        assert_eq!(nearest.hyperedges[0].summary, "degree one");
        assert!(nearest.hyperedges[0].score > nearest.hyperedges[1].score);
        let lexical =
            search_graph(&db, scope(vec![a.clone()], &["Seed one", "Seed two"], 1)).unwrap();
        assert_eq!(lexical.entities[0].name, "Seed two");
        assert_eq!(lexical.entities[1].name, "Seed one");
        assert!(lexical.entities[0].score > lexical.entities[1].score);
        assert!(search_graph(&db, vector_scope(id('8')))
            .unwrap()
            .hyperedges
            .is_empty());
    }

    #[test]
    fn rejects_over_budget_scope_without_silently_dropping_later_edges() {
        let mut db = database();
        let a = id('a');
        seed_chunks(&mut db, &a, &id('c'), 1);
        save_graph(
            &mut db,
            batch(
                &a,
                vec![entity("Alpha", "method", ""), entity("Beta", "task", "")],
                vec![edge(&a, 0, "seed", &["Alpha", "Beta"])],
            ),
        )
        .unwrap();
        db.execute(
            "WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < ?3)
            INSERT INTO kg_hyperedges(paper_id,page,chunk_id,summary,edge_kind,weight)
            SELECT ?1,1,?2,'extra relation','binary',1 FROM seq",
            params![a, format!("{a}:0"), MAX_GRAPH_EDGES],
        )
        .unwrap();
        assert!(matches!(
            search_graph(&db, scope(vec![a], &["Alpha"], 1)),
            Err(KnowledgeError::Invalid)
        ));
    }

    #[test]
    fn rejects_wrong_origins_preserves_previous_graph_and_hides_stale_chunk_fingerprints() {
        let mut db = database();
        let a = id('a');
        let b = id('b');
        seed_chunks(&mut db, &a, &id('c'), 1);
        seed_chunks(&mut db, &b, &id('c'), 1);
        let entities = vec![
            entity("Query entity", "concept", ""),
            entity("Second", "method", ""),
        ];
        save_graph(
            &mut db,
            batch(
                &a,
                entities.clone(),
                vec![edge(&a, 0, "valid", &["Query entity", "Second"])],
            ),
        )
        .unwrap();
        for wrong in [
            edge(&b, 0, "wrong paper", &["Query entity", "Second"]),
            edge(&a, 1, "wrong page", &["Query entity", "Second"]),
        ] {
            assert!(matches!(
                save_graph(&mut db, batch(&a, entities.clone(), vec![wrong])),
                Err(KnowledgeError::Invalid)
            ));
        }
        for hidden in [id('d'), id('e')] {
            assert!(matches!(
                save_graph(&mut db, batch(&hidden, vec![], vec![])),
                Err(KnowledgeError::Locked)
            ));
        }
        assert_eq!(
            search_graph(&db, scope(vec![a.clone()], &["Query entity"], 1))
                .unwrap()
                .hyperedges[0]
                .summary,
            "valid"
        );
        seed_chunks(&mut db, &a, &id('8'), 1);
        assert!(
            search_graph(&db, scope(vec![a.clone()], &["Query entity"], 1))
                .unwrap()
                .hyperedges
                .is_empty()
        );
        assert_eq!(
            graph_stats(&db, Some(vec![a])).unwrap().indexed_paper_count,
            0
        );
    }

    #[test]
    fn records_build_error_without_persisting_partial_extractions() {
        let mut db = database();
        let a = id('a');
        seed_chunks(&mut db, &a, &id('c'), 1);
        let mut failure = batch(&a, vec![entity("partial", "method", "")], vec![]);
        failure.status = "error".into();
        assert!(matches!(
            save_graph(&mut db, failure),
            Err(KnowledgeError::Invalid)
        ));
        let mut failure = batch(&a, vec![], vec![]);
        failure.status = "error".into();
        save_graph(&mut db, failure).unwrap();
        let status = graph_stats(&db, Some(vec![a])).unwrap();
        assert_eq!(status.indexed_paper_count, 0);
        assert_eq!(status.papers[0].status, "error");
        assert_eq!(status.entity_count, 0);
    }
}

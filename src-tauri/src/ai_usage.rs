use crate::{db::DatabaseState, sql, sql_params};
use rbatis::{Executor, RBatis};
use rbs::Value;
use serde::{Deserialize, Serialize};
use tauri::State;
use time::{
    format_description::well_known::Rfc3339, macros::format_description, Date, Duration,
    OffsetDateTime, UtcOffset,
};

const DEFAULT_PAGE_SIZE: u32 = 50;
const MAX_PAGE_SIZE: u32 = 200;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_RETENTION_DAYS: u32 = 36_500;

#[derive(Debug, thiserror::Error)]
pub enum AiUsageError {
    #[error("AI_USAGE_INVALID_INPUT: {0}")]
    InvalidInput(&'static str),
    #[error("AI_USAGE_DATABASE_ERROR: could not access usage logs")]
    Database(#[from] rbatis::Error),
}

impl Serialize for AiUsageError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Scene {
    LibraryChat,
    DirectChat,
    ReaderChat,
    Enrich,
    Embedding,
    Hypergraph,
    Rerank,
    Probe,
}

impl Scene {
    fn as_str(self) -> &'static str {
        match self {
            Self::LibraryChat => "library_chat",
            Self::DirectChat => "direct_chat",
            Self::ReaderChat => "reader_chat",
            Self::Enrich => "enrich",
            Self::Embedding => "embedding",
            Self::Hypergraph => "hypergraph",
            Self::Rerank => "rerank",
            Self::Probe => "probe",
        }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Success,
    Error,
    Cancelled,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Error => "error",
            Self::Cancelled => "cancelled",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAiUsageLog {
    created_at: Option<String>,
    scene: Scene,
    provider_id: Option<String>,
    provider_name: String,
    model: String,
    #[serde(default)]
    prompt_tokens: u32,
    #[serde(default)]
    completion_tokens: u32,
    #[serde(default)]
    reasoning_tokens: u32,
    #[serde(default)]
    cached_tokens: u32,
    #[serde(default)]
    total_tokens: u32,
    #[serde(default)]
    estimated: bool,
    #[serde(default)]
    latency_ms: u32,
    status: Status,
    error_summary: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Range {
    Today,
    #[serde(rename = "7d")]
    SevenDays,
    #[serde(rename = "30d")]
    ThirtyDays,
    All,
}

#[derive(Clone, Copy, Deserialize)]
pub struct AiUsageQuery {
    range: Range,
    scene: Option<Scene>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageLogQuery {
    #[serde(flatten)]
    usage: AiUsageQuery,
    status: Option<Status>,
    search: Option<String>,
    limit: Option<u32>,
    offset: Option<u64>,
    max_id: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageSummary {
    totals: Totals,
    daily: Vec<DailyUsage>,
    by_scene: Vec<SceneUsage>,
    by_model: Vec<ModelUsage>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct Totals {
    request_count: u64,
    success_count: u64,
    error_count: u64,
    cancelled_count: u64,
    prompt_tokens: u64,
    completion_tokens: u64,
    reasoning_tokens: u64,
    cached_tokens: u64,
    total_tokens: u64,
    estimated_count: u64,
    avg_latency_ms: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct DailyUsage {
    day: String,
    prompt_tokens: u64,
    completion_tokens: u64,
    reasoning_tokens: u64,
    total_tokens: u64,
    request_count: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct SceneUsage {
    scene: String,
    request_count: u64,
    total_tokens: u64,
    prompt_tokens: u64,
    completion_tokens: u64,
    avg_latency_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelUsage {
    provider_name: String,
    model: String,
    request_count: u64,
    total_tokens: u64,
    avg_latency_ms: f64,
    error_count: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiUsageLog {
    id: u64,
    created_at: String,
    day_bucket: String,
    scene: String,
    provider_id: Option<String>,
    provider_name: String,
    model: String,
    prompt_tokens: u32,
    completion_tokens: u32,
    reasoning_tokens: u32,
    cached_tokens: u32,
    total_tokens: u32,
    estimated: bool,
    latency_ms: u32,
    status: String,
    error_summary: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageLogPage {
    items: Vec<AiUsageLog>,
    total: u64,
    limit: u32,
    offset: u64,
    has_more: bool,
    snapshot_max_id: u64,
}

#[tauri::command]
pub async fn record_ai_usage(
    state: State<'_, DatabaseState>,
    entry: NewAiUsageLog,
) -> Result<(), AiUsageError> {
    record(&state.active.read().await.rb, entry).await
}

#[tauri::command]
pub async fn load_ai_usage_summary(
    state: State<'_, DatabaseState>,
    query: AiUsageQuery,
) -> Result<AiUsageSummary, AiUsageError> {
    summary(&state.active.read().await.rb, query, OffsetDateTime::now_utc().date()).await
}

#[tauri::command]
pub async fn list_ai_usage_logs(
    state: State<'_, DatabaseState>,
    query: AiUsageLogQuery,
) -> Result<AiUsageLogPage, AiUsageError> {
    list(&state.active.read().await.rb, query, OffsetDateTime::now_utc().date()).await
}

#[tauri::command]
pub async fn clear_ai_usage_logs(
    state: State<'_, DatabaseState>,
    before_days: Option<u32>,
) -> Result<u64, AiUsageError> {
    clear(&state.active.read().await.rb, before_days, OffsetDateTime::now_utc().date()).await
}

fn label<'a>(value: &'a str, limit: usize, field: &'static str) -> Result<&'a str, AiUsageError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > limit || value.chars().any(char::is_control)
    {
        return Err(AiUsageError::InvalidInput(field));
    }
    Ok(trimmed)
}

fn timestamp(value: Option<&str>) -> Result<OffsetDateTime, AiUsageError> {
    let Some(value) = value else {
        return Ok(OffsetDateTime::now_utc());
    };
    let invalid = AiUsageError::InvalidInput("createdAt must be an RFC 3339 timestamp");
    if value.len() > 64 {
        return Err(invalid);
    }
    OffsetDateTime::parse(value, &Rfc3339)
        .ok()
        .and_then(|parsed| parsed.checked_to_offset(UtcOffset::UTC))
        .filter(|utc| (0..=9999).contains(&utc.year()))
        .ok_or(invalid)
}

fn error_category(status: Status, summary: Option<&str>) -> Option<&'static str> {
    if status == Status::Success {
        return None;
    }
    // Store only application classifications. Provider response text and
    // arbitrary IPC values may contain request excerpts or credentials.
    summary.map(|code| match code {
        "cancelled" => "cancelled",
        "timeout" => "timeout",
        "unauthorized" => "unauthorized",
        "forbidden" => "forbidden",
        "rate_limit" => "rate_limit",
        "network" => "network",
        "invalid_request" => "invalid_request",
        "invalid_response" => "invalid_response",
        _ => "request_failed",
    })
}

async fn record(db: &RBatis, entry: NewAiUsageLog) -> Result<(), AiUsageError> {
    let provider_id = entry
        .provider_id
        .as_deref()
        .map(|id| label(id, 128, "invalid providerId"))
        .transpose()?;
    let provider_name = label(&entry.provider_name, 80, "invalid providerName")?;
    let model = label(&entry.model, 200, "invalid model")?;
    let utc = timestamp(entry.created_at.as_deref())?;
    // A fixed fractional width keeps TEXT ordering chronological across all rows.
    let created_at = utc
        .format(format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .map_err(|_| AiUsageError::InvalidInput("invalid createdAt"))?;
    let day_bucket = utc.date().to_string();

    db.exec(
        "INSERT INTO ai_usage_logs (
            created_at, day_bucket, scene, provider_id, provider_name, model,
            prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens,
            total_tokens, estimated, latency_ms, status, error_summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        sql_params![
            created_at,
            day_bucket,
            entry.scene.as_str(),
            provider_id,
            provider_name,
            model,
            entry.prompt_tokens,
            entry.completion_tokens,
            entry.reasoning_tokens,
            entry.cached_tokens,
            entry.total_tokens,
            u32::from(entry.estimated),
            entry.latency_ms,
            entry.status.as_str(),
            error_category(entry.status, entry.error_summary.as_deref())
        ],
    )
        .await?;
    Ok(())
}

struct Filter {
    where_sql: String,
    params: Vec<Value>,
}

impl Filter {
    fn new(query: AiUsageQuery, today: Date) -> Self {
        let mut filter = Self {
            where_sql: " WHERE 1 = 1".into(),
            params: vec![],
        };
        let days = match query.range {
            Range::Today => Some(0),
            Range::SevenDays => Some(6),
            Range::ThirtyDays => Some(29),
            Range::All => None,
        };
        if let Some(days) = days {
            let start = today.saturating_sub(Duration::days(days));
            filter.where_sql.push_str(" AND day_bucket BETWEEN ? AND ?");
            filter
                .params
                .extend(sql_params![start.to_string(), today.to_string()]);
        }
        if let Some(scene) = query.scene {
            filter.where_sql.push_str(" AND scene = ?");
            filter.params.extend(sql_params![scene.as_str()]);
        }
        filter
    }

    fn list(query: &AiUsageLogQuery, today: Date) -> Result<Self, AiUsageError> {
        let mut filter = Self::new(query.usage, today);
        if let Some(max_id) = query.max_id {
            if max_id > MAX_SAFE_INTEGER {
                return Err(AiUsageError::InvalidInput("invalid maxId"));
            }
            // IDs increase on insert even if createdAt is backdated. A fixed
            // ceiling preserves offsets as new calls finish during pagination.
            filter.where_sql.push_str(" AND id <= ?");
            filter.params.extend(sql_params![max_id]);
        }
        if let Some(status) = query.status {
            filter.where_sql.push_str(" AND status = ?");
            filter.params.extend(sql_params![status.as_str()]);
        }
        if let Some(search) = query
            .search
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            let search = label(search, 200, "invalid search")?;
            // Use literal substring matching. % and _ are model-name characters,
            // and should never be interpreted as search operators.
            filter.where_sql.push_str(" AND (instr(lower(provider_name), lower(?)) > 0 OR instr(lower(model), lower(?)) > 0)");
            filter.params.extend(sql_params![search, search]);
        }
        Ok(filter)
    }

    fn select(&self, columns: &str, tail: &str) -> String {
        format!(
            "SELECT {columns} FROM ai_usage_logs {} {tail}",
            self.where_sql
        )
    }
}

async fn summary(
    db: &RBatis,
    query: AiUsageQuery,
    today: Date,
) -> Result<AiUsageSummary, AiUsageError> {
    let filter = Filter::new(query, today);
    let tx = sql::read(db).await?;
    let result = summary_in_snapshot(&tx, filter).await;
    sql::finish(&tx, result).await
}

async fn summary_in_snapshot(
    tx: &dyn Executor,
    filter: Filter,
) -> Result<AiUsageSummary, AiUsageError> {
    let [totals]: [Totals; 1] = sql::query(
        tx,
        &filter.select(
            "COUNT(*) AS request_count,
         COUNT(CASE WHEN status = 'success' THEN 1 END) AS success_count,
         COUNT(CASE WHEN status = 'error' THEN 1 END) AS error_count,
         COUNT(CASE WHEN status = 'cancelled' THEN 1 END) AS cancelled_count,
         COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
         COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
         COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
         COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COUNT(CASE WHEN estimated = 1 THEN 1 END) AS estimated_count,
         COALESCE(AVG(latency_ms), 0.0) AS avg_latency_ms",
            "",
        ),
        filter.params.clone(),
    )
        .await?;
    let daily = sql::query(
        tx,
        &filter.select(
            "day_bucket AS day, SUM(prompt_tokens) AS prompt_tokens,
         SUM(completion_tokens) AS completion_tokens, SUM(reasoning_tokens) AS reasoning_tokens,
         SUM(total_tokens) AS total_tokens, COUNT(*) AS request_count",
            "GROUP BY day_bucket ORDER BY day_bucket ASC",
        ),
        filter.params.clone(),
    )
        .await?;
    let by_scene = sql::query(
        tx,
        &filter.select(
            "scene, COUNT(*) AS request_count, SUM(total_tokens) AS total_tokens,
         SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens,
         AVG(latency_ms) AS avg_latency_ms",
            "GROUP BY scene ORDER BY total_tokens DESC, request_count DESC, scene ASC",
        ),
        filter.params.clone(),
    )
        .await?;
    // The SQLite driver parses JSON-looking TEXT. Project user labels as
    // bytes to preserve names such as "null", "123", and "[local]" verbatim.
    let model_sql = filter.select(
        "CAST(provider_name AS BLOB) AS provider_name, CAST(model AS BLOB) AS model,
         COUNT(*) AS request_count, SUM(total_tokens) AS total_tokens,
         AVG(latency_ms) AS avg_latency_ms, COUNT(CASE WHEN status = 'error' THEN 1 END) AS error_count",
        "GROUP BY ai_usage_logs.provider_name, ai_usage_logs.model
         ORDER BY total_tokens DESC, request_count DESC, ai_usage_logs.provider_name ASC, ai_usage_logs.model ASC",
    );
    let by_model = sql::rows(tx, &model_sql, filter.params)
        .await?
        .iter()
        .map(|row| {
            Ok(ModelUsage {
                provider_name: row.named("provider_name")?,
                model: row.named("model")?,
                request_count: row.named("request_count")?,
                total_tokens: row.named("total_tokens")?,
                avg_latency_ms: row.named("avg_latency_ms")?,
                error_count: row.named("error_count")?,
            })
        })
        .collect::<sql::Result<Vec<_>>>()?;
    Ok(AiUsageSummary {
        totals,
        daily,
        by_scene,
        by_model,
    })
}

async fn list(
    db: &RBatis,
    query: AiUsageLogQuery,
    today: Date,
) -> Result<AiUsageLogPage, AiUsageError> {
    let filter = Filter::list(&query, today)?;
    let limit = query
        .limit
        .unwrap_or(DEFAULT_PAGE_SIZE)
        .clamp(1, MAX_PAGE_SIZE);
    let offset = query.offset.unwrap_or(0);
    if offset > MAX_SAFE_INTEGER {
        return Err(AiUsageError::InvalidInput("invalid offset"));
    }

    let tx = sql::read(db).await?;
    let result = list_in_snapshot(&tx, filter, limit, offset).await;
    sql::finish(&tx, result).await
}

async fn list_in_snapshot(
    tx: &dyn Executor,
    mut filter: Filter,
    limit: u32,
    offset: u64,
) -> Result<AiUsageLogPage, AiUsageError> {
    let aggregate = sql::one(
        tx,
        &filter.select("COUNT(*) AS total, COALESCE(MAX(id), 0) AS max_id", ""),
        filter.params.clone(),
    )
        .await?;
    let total = aggregate.named("total")?;
    let snapshot_max_id = aggregate.named("max_id")?;
    let statement = filter.select(
        "id, created_at, day_bucket, scene, CAST(provider_id AS BLOB) AS provider_id,
         CAST(provider_name AS BLOB) AS provider_name, CAST(model AS BLOB) AS model,
         prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens, total_tokens,
         estimated, latency_ms, status, error_summary",
        "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
    );
    filter.params.extend(sql_params![limit, offset]);
    let items = sql::rows(tx, &statement, filter.params)
        .await?
        .iter()
        .map(decode_log)
        .collect::<sql::Result<Vec<_>>>()?;
    let has_more = offset + (items.len() as u64) < total;
    Ok(AiUsageLogPage {
        items,
        total,
        limit,
        offset,
        has_more,
        snapshot_max_id,
    })
}

fn decode_log(row: &sql::Row) -> sql::Result<AiUsageLog> {
    Ok(AiUsageLog {
        id: row.named("id")?,
        created_at: row.named("created_at")?,
        day_bucket: row.named("day_bucket")?,
        scene: row.named("scene")?,
        provider_id: row.named("provider_id")?,
        provider_name: row.named("provider_name")?,
        model: row.named("model")?,
        prompt_tokens: row.named("prompt_tokens")?,
        completion_tokens: row.named("completion_tokens")?,
        reasoning_tokens: row.named("reasoning_tokens")?,
        cached_tokens: row.named("cached_tokens")?,
        total_tokens: row.named("total_tokens")?,
        estimated: row.named("estimated")?,
        latency_ms: row.named("latency_ms")?,
        status: row.named("status")?,
        error_summary: row.named("error_summary")?,
    })
}

async fn clear(db: &RBatis, before_days: Option<u32>, today: Date) -> Result<u64, AiUsageError> {
    let result = if let Some(days) = before_days {
        if days > MAX_RETENTION_DAYS {
            return Err(AiUsageError::InvalidInput("invalid beforeDays"));
        }
        let cutoff = today
            .saturating_sub(Duration::days(days.into()))
            .to_string();
        db.exec(
            "DELETE FROM ai_usage_logs WHERE day_bucket < ?",
            sql_params![cutoff],
        )
            .await?
    } else {
        db.exec("DELETE FROM ai_usage_logs", vec![]).await?
    };
    Ok(result.rows_affected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{apply_migrations, open_memory};
    use serde_json::{json, Value as Json};
    use time::macros::date;

    const TODAY: Date = date!(2026 - 12 - 03);

    async fn ledger() -> RBatis {
        let db = open_memory().await;
        apply_migrations(&db).await.unwrap();
        db
    }

    fn input(created_at: &str, scene: &str, status: &str, model: &str, tokens: u32) -> Json {
        json!({
            "createdAt": created_at, "scene": scene, "status": status,
            "providerName": "Local AI", "model": model,
            "promptTokens": tokens, "completionTokens": 4,
            "reasoningTokens": 2, "cachedTokens": 1, "totalTokens": tokens + 4,
            "latencyMs": tokens * 10, "estimated": status != "success"
        })
    }

    async fn insert(db: &RBatis, input: Json) {
        record(db, serde_json::from_value(input).unwrap())
            .await
            .unwrap();
    }

    async fn read_summary(db: &RBatis, query: Json) -> AiUsageSummary {
        summary(db, serde_json::from_value(query).unwrap(), TODAY)
            .await
            .unwrap()
    }

    async fn read_page(db: &RBatis, query: Json) -> AiUsageLogPage {
        list(db, serde_json::from_value(query).unwrap(), TODAY)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn migration_is_idempotent_and_roundtrips_utc_metadata_without_provider_error_text() {
        let db = ledger().await;
        apply_migrations(&db).await.unwrap();
        let migrations: u64 = sql::scalar(
            &db,
            "SELECT COUNT(*) FROM schema_migrations WHERE version = '011_ai_usage_logs'",
            vec![],
        )
            .await
            .unwrap();
        assert_eq!(migrations, 1);
        let indexes: u64 = sql::scalar(&db,
                                       "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ai_usage_logs' AND name IN (
                'idx_ai_usage_logs_created_at', 'idx_ai_usage_logs_day_scene', 'idx_ai_usage_logs_model'
            )", vec![],
        ).await.unwrap();
        assert_eq!(indexes, 3);

        insert(&db, json!({
            "createdAt": "2026-12-03T00:05:00.456789+01:00", "scene": "reader_chat", "status": "error",
            "providerId": "123", "providerName": "null", "model": "[1, 2]",
            "errorSummary": format!("private test credential and document excerpt {}", "文".repeat(300)),
        })).await;
        insert(
            &db,
            json!({
                "createdAt": "2026-12-03T00:05:00Z", "scene": "probe", "status": "cancelled",
                "providerName": "Local", "model": "Model", "errorSummary": "cancelled"
            }),
        )
            .await;
        insert(
            &db,
            json!({
                "scene": "probe", "status": "success", "providerName": "Local", "model": "Model",
                "errorSummary": "request_failed"
            }),
        )
            .await;

        let page = read_page(&db, json!({ "range": "all", "scene": "reader_chat" })).await;
        let log = serde_json::to_value(&page.items[0]).unwrap();
        assert_eq!(
            log,
            json!({
                "id": 1, "createdAt": "2026-12-02T23:05:00.456Z", "dayBucket": "2026-12-02", "scene": "reader_chat",
                "providerId": "123", "providerName": "null", "model": "[1, 2]", "promptTokens": 0, "completionTokens": 0,
                "reasoningTokens": 0, "cachedTokens": 0, "totalTokens": 0, "estimated": false, "latencyMs": 0,
                "status": "error", "errorSummary": "request_failed",
            })
        );
        let all = read_page(&db, json!({ "range": "all" })).await;
        assert_eq!(
            all.items
                .iter()
                .find(|item| item.id == 2)
                .unwrap()
                .error_summary
                .as_deref(),
            Some("cancelled")
        );
        let success = all.items.iter().find(|item| item.id == 3).unwrap();
        assert!(success.error_summary.is_none());
        assert!(success.provider_id.is_none());
        let now = OffsetDateTime::parse(&success.created_at, &Rfc3339).unwrap();
        assert!((OffsetDateTime::now_utc() - now).whole_seconds().abs() < 10);
        let model_summary =
            read_summary(&db, json!({ "range": "all", "scene": "reader_chat" })).await;
        assert_eq!(model_summary.by_model[0].provider_name, "null");
        assert_eq!(model_summary.by_model[0].model, "[1, 2]");
        assert_eq!(model_summary.by_model[0].error_count, 1);
    }

    #[tokio::test]
    async fn aggregates_consistent_totals_and_breakdowns_on_utc_range_and_scene_boundaries() {
        let db = ledger().await;
        for (timestamp, scene, status, model, tokens) in [
            (
                "2026-12-03T23:59:59.999Z",
                "library_chat",
                "success",
                "chat",
                10,
            ),
            ("2026-12-03T12:00:00Z", "library_chat", "error", "chat", 6),
            (
                "2026-12-03T09:00:00Z",
                "reader_chat",
                "cancelled",
                "chat",
                2,
            ),
            (
                "2026-12-03T00:30:00+01:00",
                "embedding",
                "success",
                "embed",
                30,
            ),
            ("2026-11-27T00:00:00Z", "embedding", "success", "embed", 3),
            ("2026-11-26T23:59:59.999Z", "probe", "success", "chat", 4),
            ("2026-11-04T00:00:00Z", "probe", "success", "chat", 5),
            ("2026-11-03T23:59:59.999Z", "probe", "success", "chat", 6),
            ("2026-12-04T00:00:00Z", "probe", "success", "chat", 7),
        ] {
            insert(&db, input(timestamp, scene, status, model, tokens)).await;
        }

        let today = read_summary(&db, json!({ "range": "today" })).await;
        assert_eq!(
            serde_json::to_value(today.totals).unwrap(),
            json!({
                "requestCount": 3, "successCount": 1, "errorCount": 1, "cancelledCount": 1,
                "promptTokens": 18, "completionTokens": 12, "reasoningTokens": 6, "cachedTokens": 3,
                "totalTokens": 30, "estimatedCount": 2, "avgLatencyMs": 60.0,
            })
        );
        assert_eq!(
            serde_json::to_value(&today.daily[0]).unwrap(),
            json!({
                "day": "2026-12-03", "promptTokens": 18, "completionTokens": 12,
                "reasoningTokens": 6, "totalTokens": 30, "requestCount": 3,
            })
        );
        assert_eq!(
            serde_json::to_value(&today.by_scene[0]).unwrap(),
            json!({
                "scene": "library_chat", "totalTokens": 24, "promptTokens": 16, "completionTokens": 8,
                "requestCount": 2, "avgLatencyMs": 80.0,
            })
        );
        assert_eq!(
            serde_json::to_value(&today.by_model[0]).unwrap(),
            json!({
                "providerName": "Local AI", "model": "chat", "requestCount": 3, "totalTokens": 30,
                "avgLatencyMs": 60.0, "errorCount": 1,
            })
        );

        let week = read_summary(&db, json!({ "range": "7d" })).await;
        assert_eq!(week.totals.request_count, 5);
        assert_eq!(
            week.daily
                .iter()
                .map(|row| row.day.as_str())
                .collect::<Vec<_>>(),
            ["2026-11-27", "2026-12-02", "2026-12-03"]
        );
        assert_eq!(week.by_model[0].model, "embed");
        let filtered = read_summary(&db, json!({ "range": "7d", "scene": "embedding" })).await;
        assert_eq!(filtered.totals.request_count, 2);
        assert_eq!(filtered.totals.total_tokens, 41);
        assert_eq!(filtered.daily.len(), 2);
        assert_eq!(filtered.by_scene.len(), 1);
        assert_eq!(filtered.by_model.len(), 1);
        assert_eq!(
            read_summary(&db, json!({ "range": "30d" }))
                .await
                .totals
                .request_count,
            7
        );
        assert_eq!(
            read_summary(&db, json!({ "range": "all" }))
                .await
                .totals
                .request_count,
            9
        );

        let empty = read_summary(&db, json!({ "range": "today", "scene": "rerank" })).await;
        assert_eq!(empty.totals.request_count, 0);
        assert_eq!(empty.totals.total_tokens, 0);
        assert_eq!(empty.totals.avg_latency_ms, 0.0);
        assert!(empty.daily.is_empty() && empty.by_scene.is_empty() && empty.by_model.is_empty());
    }

    #[tokio::test]
    async fn filters_and_paginates_in_stable_order_with_literal_provider_and_model_search() {
        let db = ledger().await;
        for (timestamp, scene, status, model) in [
            (
                "2026-12-03T09:00:00Z",
                "library_chat",
                "error",
                "llm%_first",
            ),
            (
                "2026-12-03T09:00:00Z",
                "library_chat",
                "error",
                "llm%_second",
            ),
            ("2026-12-03T10:00:00Z", "library_chat", "success", "llm%_ok"),
            (
                "2026-12-03T11:00:00Z",
                "reader_chat",
                "error",
                "llm%_reader",
            ),
            (
                "2026-12-03T12:00:00Z",
                "library_chat",
                "error",
                "llmX_wrong",
            ),
            (
                "2026-12-02T12:00:00Z",
                "library_chat",
                "error",
                "llm%_yesterday",
            ),
        ] {
            insert(&db, input(timestamp, scene, status, model, 1)).await;
        }
        let mut query = json!({ "range": "today", "scene": "library_chat", "status": "error", "search": " LLM%_ ", "limit": 1 });
        let first = read_page(&db, query.clone()).await;
        assert_eq!(
            (first.total, first.limit, first.offset, first.has_more),
            (2, 1, 0, true)
        );
        assert_eq!(first.items[0].model, "llm%_second");
        query["offset"] = json!(1);
        let next = read_page(&db, query).await;
        assert_eq!(
            (next.total, next.limit, next.offset, next.has_more),
            (2, 1, 1, false)
        );
        assert_eq!(next.items[0].model, "llm%_first");

        let by_provider = read_page(
            &db,
            json!({ "range": "all", "search": "local ai", "limit": 900 }),
        )
            .await;
        assert_eq!(by_provider.total, 6);
        assert_eq!(by_provider.limit, 200);
        let invalid_search =
            read_page(&db, json!({ "range": "all", "search": "' OR 1=1 --" })).await;
        assert_eq!(invalid_search.total, 0);
        assert_eq!(invalid_search.limit, 50);
        let beyond_end = read_page(&db, json!({ "range": "all", "offset": 9 })).await;
        assert!(beyond_end.items.is_empty() && !beyond_end.has_more);
    }

    #[tokio::test]
    async fn preserves_pagination_offsets_when_newer_and_backdated_calls_finish() {
        let db = ledger().await;
        for timestamp in [
            "2026-12-03T08:00:00Z",
            "2026-12-03T09:00:00Z",
            "2026-12-03T10:00:00Z",
        ] {
            insert(&db, input(timestamp, "probe", "success", "chat", 1)).await;
        }
        let first = read_page(&db, json!({ "range": "all", "limit": 1 })).await;
        assert_eq!(first.snapshot_max_id, 3);
        assert_eq!(
            serde_json::to_value(&first).unwrap()["snapshotMaxId"],
            json!(3)
        );
        assert_eq!(first.items[0].id, 3);

        insert(
            &db,
            input("2026-12-03T11:00:00Z", "probe", "success", "chat", 1),
        )
            .await;
        insert(
            &db,
            input("2026-12-03T08:30:00Z", "probe", "success", "chat", 1),
        )
            .await;
        let remaining = read_page(
            &db,
            json!({ "range": "all", "offset": 1, "maxId": first.snapshot_max_id }),
        )
            .await;
        assert_eq!(
            remaining
                .items
                .iter()
                .map(|item| item.id)
                .collect::<Vec<_>>(),
            [2, 1]
        );
        assert_eq!(remaining.total, 3);
        assert_eq!(remaining.snapshot_max_id, 3);
        assert!(!remaining.has_more);

        let fresh = read_page(&db, json!({ "range": "all" })).await;
        assert_eq!(
            fresh.items.iter().map(|item| item.id).collect::<Vec<_>>(),
            [4, 3, 2, 5, 1]
        );
        assert_eq!(fresh.snapshot_max_id, 5);
        let empty = read_page(&db, json!({ "range": "all", "maxId": 0 })).await;
        assert!(empty.items.is_empty());
        assert_eq!(empty.snapshot_max_id, 0);
    }

    #[tokio::test]
    async fn clears_only_records_older_than_the_cutoff_or_the_entire_ledger() {
        let db = ledger().await;
        for timestamp in [
            "2026-12-01T23:59:59.999Z",
            "2026-12-02T00:00:00Z",
            "2026-12-03T00:00:00Z",
        ] {
            insert(&db, input(timestamp, "probe", "success", "chat", 1)).await;
        }
        assert!(clear(&db, Some(MAX_RETENTION_DAYS + 1), TODAY)
            .await
            .is_err());
        assert_eq!(clear(&db, Some(1), TODAY).await.unwrap(), 1);
        assert_eq!(clear(&db, Some(0), TODAY).await.unwrap(), 1);
        let remaining = read_page(&db, json!({ "range": "all" })).await;
        assert_eq!(remaining.items[0].day_bucket, "2026-12-03");
        assert_eq!(clear(&db, None, TODAY).await.unwrap(), 1);
        assert_eq!(clear(&db, None, TODAY).await.unwrap(), 0);
        assert_eq!(read_page(&db, json!({ "range": "all" })).await.total, 0);
    }

    #[tokio::test]
    async fn rejects_invalid_entry_and_query_inputs_before_storage() {
        let db = ledger().await;
        for (field, value) in [
            ("scene", json!("unknown")),
            ("status", json!("failure")),
            ("promptTokens", json!(-1)),
            ("completionTokens", json!(1.5)),
            ("totalTokens", json!(4_294_967_296u64)),
            ("latencyMs", json!(-1)),
        ] {
            let mut request = input("2026-12-03T09:00:00Z", "probe", "success", "chat", 1);
            request[field] = value;
            assert!(
                serde_json::from_value::<NewAiUsageLog>(request).is_err(),
                "accepted {field}"
            );
        }
        for (field, value) in [
            ("createdAt", json!("2026-02-30T00:00:00Z")),
            ("providerName", json!(" ")),
            ("model", json!("A".repeat(201))),
            ("model", json!("chat\n")),
            ("providerId", json!("x".repeat(129))),
        ] {
            let mut request = input("2026-12-03T09:00:00Z", "probe", "success", "chat", 1);
            request[field] = value;
            assert!(
                matches!(
                    record(&db, serde_json::from_value(request).unwrap()).await,
                    Err(AiUsageError::InvalidInput(_))
                ),
                "accepted {field}"
            );
        }
        assert!(serde_json::from_value::<AiUsageQuery>(json!({"range": "5d"})).is_err());
        for invalid in [
            json!({ "range": "all", "offset": MAX_SAFE_INTEGER + 1 }),
            json!({ "range": "all", "maxId": MAX_SAFE_INTEGER + 1 }),
        ] {
            assert!(matches!(
                list(&db, serde_json::from_value(invalid).unwrap(), TODAY).await,
                Err(AiUsageError::InvalidInput(_))
            ));
        }
        let query =
            serde_json::from_value(json!({ "range": "all", "search": "x".repeat(201) })).unwrap();
        assert!(matches!(
            list(&db, query, TODAY).await,
            Err(AiUsageError::InvalidInput(_))
        ));
        assert_eq!(read_page(&db, json!({ "range": "all" })).await.total, 0);
    }
}

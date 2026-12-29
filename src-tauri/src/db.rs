use crate::{sql, sql_params};
use rbatis::{DefaultPool, Executor, RBatis};
use rbdc_sqlite::{SqliteConnectOptions, SqliteDriver, SqliteJournalMode};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;
use time::OffsetDateTime;

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: "001_init",
        sql: include_str!("migrations/001_init.sql"),
    },
    Migration {
        version: "002_reader_core_completion",
        sql: include_str!("migrations/002_reader_core_completion.sql"),
    },
    Migration {
        version: "003_workbench_stabilization",
        sql: include_str!("migrations/003_workbench_stabilization.sql"),
    },
    Migration {
        version: "004_tag_activity_log",
        sql: include_str!("migrations/004_tag_activity_log.sql"),
    },
    Migration {
        version: "005_recent_file_management",
        sql: include_str!("migrations/005_recent_file_management.sql"),
    },
    Migration {
        version: "006_bookmark_management",
        sql: include_str!("migrations/006_bookmark_management.sql"),
    },
    Migration {
        version: "007_research_library",
        sql: include_str!("migrations/007_research_library.sql"),
    },
    Migration {
        version: "008_knowledge_vectors",
        sql: include_str!("migrations/008_knowledge_vectors.sql"),
    },
    Migration {
        version: "009_knowledge_fts",
        sql: include_str!("migrations/009_knowledge_fts.sql"),
    },
    Migration {
        version: "010_knowledge_hypergraph",
        sql: include_str!("migrations/010_knowledge_hypergraph.sql"),
    },
    Migration {
        version: "011_ai_usage_logs",
        sql: include_str!("migrations/011_ai_usage_logs.sql"),
    },
    Migration {
        version: "012_knowledge_hnsw",
        sql: include_str!("migrations/012_knowledge_hnsw.sql"),
    },
    Migration {
        version: "013_pdf_outline_overrides",
        sql: include_str!("migrations/013_pdf_outline_overrides.sql"),
    },
];
const READER_PREFERENCES_KEY: &str = "reader_preferences";
pub const DEFAULT_CACHE_TOTAL_BYTES: i64 = 5 * 1024 * 1024 * 1024;

struct Migration {
    version: &'static str,
    sql: &'static str,
}

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("database error: {0}")]
    Rbatis(#[from] rbatis::Error),
    #[error("database error: Query returned no rows")]
    NotFound,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("PDF 目录无效：{0}")]
    InvalidPdfOutline(String),
}

impl serde::Serialize for DbError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub use crate::storage_location::DatabaseState;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedDocument {
    pub document_key: String,
    pub path: Option<String>,
    pub display_name: String,
    pub file_size: Option<i64>,
    pub modified_at: Option<String>,
    pub page_count: Option<i64>,
    pub last_page: i64,
    pub progress: f64,
    pub missing: bool,
    pub last_opened_at: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPdfOutlineItem {
    pub title: String,
    pub page: Option<i64>,
    pub depth: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedHistory {
    pub current_page: i64,
    pub back_stack: Vec<i64>,
    pub forward_stack: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedSessionTab {
    pub document_key: String,
    pub tab_order: i64,
    pub page: i64,
    pub zoom: f64,
    pub history: PersistedHistory,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedReaderSession {
    pub active_document_key: Option<String>,
    pub sidebar_open: bool,
    pub tabs: Vec<PersistedSessionTab>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedBookmark {
    pub id: Option<i64>,
    pub document_key: String,
    pub page: i64,
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedBookmarkRecord {
    pub id: Option<i64>,
    pub document_key: String,
    pub document_display_name: Option<String>,
    pub document_path: Option<String>,
    pub document_missing: bool,
    pub page: i64,
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkDashboard {
    pub total_bookmarks: i64,
    pub groups: Vec<BookmarkDashboardGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkDashboardGroup {
    pub document: BookmarkDashboardDocument,
    pub bookmark_count: i64,
    pub bookmarks: Vec<PersistedBookmark>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkDashboardDocument {
    pub document_key: String,
    pub display_name: String,
    pub path: Option<String>,
    pub missing: bool,
    pub file_size: Option<i64>,
    pub page_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedAnnotation {
    pub id: Option<i64>,
    pub document_key: String,
    pub page: i64,
    pub r#type: String,
    pub color: String,
    pub text: Option<String>,
    pub quote: Option<String>,
    pub areas: serde_json::Value,
    #[serde(default)]
    pub tag_ids: Option<Vec<i64>>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedAnnotationRecord {
    pub id: Option<i64>,
    pub document_key: String,
    pub document_display_name: Option<String>,
    pub document_path: Option<String>,
    pub document_missing: bool,
    pub page: i64,
    pub r#type: String,
    pub color: String,
    pub text: Option<String>,
    pub quote: Option<String>,
    pub areas: serde_json::Value,
    #[serde(default)]
    pub tag_ids: Option<Vec<i64>>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub used_bytes: i64,
    pub total_bytes: i64,
    pub file_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteDocument {
    pub document_key: String,
    pub display_name: String,
    pub path: Option<String>,
    pub last_page: i64,
    pub progress: f64,
    pub page_count: Option<i64>,
    pub missing: bool,
    pub last_opened_at: Option<String>,
    pub tag_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTag {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub document_count: i64,
    pub annotation_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDashboard {
    pub overview: TagDashboardOverview,
    pub tags: Vec<TagDashboardTagRow>,
    pub details: Vec<TagDashboardDetail>,
    pub recommendations: Vec<TagDashboardRecommendation>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDashboardOverview {
    pub total_tags: i64,
    pub active_tags: i64,
    pub total_usage: i64,
    pub orphan_tags: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDashboardTagRow {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub usage_count: i64,
    pub document_count: i64,
    pub annotation_count: i64,
    pub recent_used_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDashboardDetail {
    pub tag: TagDashboardTagRow,
    pub documents: Vec<TagDashboardDocument>,
    pub folder_distribution: Vec<TagFolderDistribution>,
    pub activities: Vec<TagActivityRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDashboardDocument {
    pub document_key: String,
    pub display_name: String,
    pub path: Option<String>,
    pub missing: bool,
    pub page_count: Option<i64>,
    pub last_opened_at: Option<String>,
    pub relation_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagFolderDistribution {
    pub folder: String,
    pub count: i64,
    pub percent: i64,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagActivityRecord {
    pub id: i64,
    pub tag_id: Option<i64>,
    pub tag_name: String,
    pub action: String,
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub target_label: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDashboardRecommendation {
    pub id: String,
    pub title: String,
    pub description: String,
    pub tag_ids: Vec<i64>,
    pub severity: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreateTagInput {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MergeTagsInput {
    pub source_tag_id: i64,
    pub target_tag_id: i64,
}

#[derive(Debug, Clone)]
struct TagActivityInput {
    tag_id: Option<i64>,
    tag_name: String,
    action: &'static str,
    target_type: Option<&'static str>,
    target_id: Option<String>,
    target_label: Option<String>,
    metadata: serde_json::Value,
}

pub async fn open_database(path: &Path) -> Result<RBatis, DbError> {
    if let Some(parent) = path.parent().filter(|path| !path.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    let rb = connect_database(path, true).await?;
    apply_migrations(&rb).await?;
    Ok(rb)
}

pub fn default_database_path(app_data_dir: PathBuf) -> PathBuf {
    app_data_dir.join("smartreader.sqlite3")
}

pub(crate) async fn connect_database(path: &Path, create: bool) -> Result<RBatis, rbatis::Error> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(create)
        .journal_mode(SqliteJournalMode::Wal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    // The default engine has no SQL log interceptor. Database parameters may
    // contain PDF bytes, extracted text, or user credentials.
    let rb = RBatis::default();
    rb.init_option::<SqliteDriver, SqliteConnectOptions, DefaultPool>(SqliteDriver {}, options)?;
    let pool = rb.get_pool()?;
    pool.set_max_open_conns(1).await;
    pool.set_max_idle_conns(1).await;
    Ok(rb)
}

#[cfg(test)]
pub(crate) async fn open_memory() -> RBatis {
    connect_database(Path::new(":memory:"), true)
        .await
        .expect("in-memory database pool")
}

pub async fn apply_migrations(rb: &RBatis) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let result = async {
        let had_schema_migrations = table_exists(&tx, "schema_migrations").await?;
        tx.exec(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TEXT NOT NULL
            )",
            vec![],
        )
            .await?;

        if !had_schema_migrations
            && column_exists(&tx, "documents", "favorite").await?
            && table_exists(&tx, "annotations").await?
        {
            mark_migration_applied(&tx, "001_init").await?;
            mark_migration_applied(&tx, "002_reader_core_completion").await?;
        }
        Ok::<_, DbError>(())
    }
        .await;
    sql::finish(&tx, result).await?;
    drop(tx);

    for migration in MIGRATIONS {
        apply_migration(rb, migration).await?;
    }
    Ok(())
}

async fn apply_migration(rb: &RBatis, migration: &Migration) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let result = async {
        let applied: i64 = sql::scalar(
            &tx,
            "SELECT count(*) FROM schema_migrations WHERE version = ?1",
            sql_params![migration.version],
        )
            .await?;
        if applied == 0 {
            // The SQLite driver executes the complete script, including the
            // inner statements of FTS5 triggers.
            sql::script(&tx, migration.sql).await?;
            mark_migration_applied(&tx, migration.version).await?;
        }
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

async fn table_exists(connection: &dyn Executor, table_name: &str) -> Result<bool, DbError> {
    let count: i64 = sql::scalar(
        connection,
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        sql_params![table_name],
    )
        .await?;
    Ok(count == 1)
}

async fn column_exists(
    connection: &dyn Executor,
    table_name: &str,
    column_name: &str,
) -> Result<bool, DbError> {
    let count: i64 = sql::scalar(
        connection,
        "SELECT count(*) FROM pragma_table_info(?1) WHERE name = ?2",
        sql_params![table_name, column_name],
    )
        .await?;
    Ok(count == 1)
}

async fn mark_migration_applied(connection: &dyn Executor, version: &str) -> Result<(), DbError> {
    connection
        .exec(
            "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            sql_params![version, now_rfc3339()],
        )
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn save_document(
    state: State<'_, DatabaseState>,
    document: PersistedDocument,
) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    upsert_document(&connection, &document).await
}

#[tauri::command]
pub async fn get_document(
    state: State<'_, DatabaseState>,
    document_key: String,
) -> Result<Option<PersistedDocument>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    get_document_tx(&connection, &document_key).await
}

#[tauri::command]
pub async fn load_pdf_outline_override(
    state: State<'_, DatabaseState>,
    document_key: String,
) -> Result<Option<Vec<PersistedPdfOutlineItem>>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    load_pdf_outline_override_tx(&connection, &document_key).await
}

#[tauri::command]
pub async fn save_pdf_outline_override(
    state: State<'_, DatabaseState>,
    document_key: String,
    items: Option<Vec<PersistedPdfOutlineItem>>,
) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    save_pdf_outline_override_tx(&connection, &document_key, items.as_deref()).await
}

fn validate_pdf_outline_document_key(document_key: &str) -> Result<(), DbError> {
    if document_key.trim().is_empty() || document_key.starts_with("paper:") {
        return Err(DbError::InvalidPdfOutline(
            "文档标识无效，库内文献目录需通过文献库存储。".to_owned(),
        ));
    }
    Ok(())
}

fn validate_pdf_outline(items: &[PersistedPdfOutlineItem]) -> Result<(), DbError> {
    let mut previous_depth: u32 = 0;
    for (index, item) in items.iter().enumerate() {
        if item.title.trim().is_empty() {
            return Err(DbError::InvalidPdfOutline(format!(
                "第 {} 项缺少标题。",
                index + 1
            )));
        }
        if item
            .page
            .is_some_and(|page| page <= 0 || page > 9_007_199_254_740_991)
        {
            return Err(DbError::InvalidPdfOutline(format!(
                "第 {} 项的页码必须为正整数或空值。",
                index + 1
            )));
        }
        if (index == 0 && item.depth != 0) || item.depth > previous_depth.saturating_add(1) {
            return Err(DbError::InvalidPdfOutline(format!(
                "第 {} 项的层级无效。",
                index + 1
            )));
        }
        previous_depth = item.depth;
    }
    Ok(())
}

pub async fn load_pdf_outline_override_tx(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Option<Vec<PersistedPdfOutlineItem>>, DbError> {
    validate_pdf_outline_document_key(document_key)?;
    let row = sql::optional(
        connection,
        "SELECT CAST(outline_json AS BLOB) AS outline_json FROM pdf_outline_overrides WHERE document_key = ?1",
        sql_params![document_key],
    )
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let items: Vec<PersistedPdfOutlineItem> =
        serde_json::from_str(&row.named::<String>("outline_json")?)?;
    validate_pdf_outline(&items)?;
    Ok(Some(items))
}

pub async fn save_pdf_outline_override_tx(
    connection: &dyn Executor,
    document_key: &str,
    items: Option<&[PersistedPdfOutlineItem]>,
) -> Result<(), DbError> {
    validate_pdf_outline_document_key(document_key)?;
    if let Some(items) = items {
        validate_pdf_outline(items)?;
        connection
            .exec(
                "INSERT INTO pdf_outline_overrides (document_key, outline_json) VALUES (?1, ?2)
                 ON CONFLICT(document_key) DO UPDATE SET outline_json = excluded.outline_json",
                sql_params![document_key, serde_json::to_string(items)?],
            )
            .await?;
    } else {
        // Absence means use the PDF's embedded outline. An empty array hides it.
        connection
            .exec(
                "DELETE FROM pdf_outline_overrides WHERE document_key = ?1",
                sql_params![document_key],
            )
            .await?;
    }
    Ok(())
}

pub async fn get_document_tx(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Option<PersistedDocument>, DbError> {
    let sql = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE document_key = ?1");
    let Some(row) = sql::optional(connection, &sql, sql_params![document_key]).await? else {
        return Ok(None);
    };
    Ok(Some(decode_document(connection, &row).await?))
}

// The SQLite driver interprets JSON-shaped TEXT. Casting projected text
// to BLOB preserves the stored spelling, including strings such as "null".
const DOCUMENT_COLUMNS: &str = "
    CAST(document_key AS BLOB) AS document_key,
    CAST(path AS BLOB) AS path,
    CAST(display_name AS BLOB) AS display_name,
    file_size,
    CAST(modified_at AS BLOB) AS modified_at,
    page_count, last_page, progress, missing,
    CAST(last_opened_at AS BLOB) AS last_opened_at";

async fn decode_document(
    connection: &dyn Executor,
    row: &sql::Row,
) -> Result<PersistedDocument, DbError> {
    let document_key: String = row.named("document_key")?;
    let tag_ids = list_document_tag_ids_tx(connection, &document_key).await?;
    Ok(PersistedDocument {
        document_key,
        path: row.named("path")?,
        display_name: row.named("display_name")?,
        file_size: row.named("file_size")?,
        modified_at: row.named("modified_at")?,
        page_count: row.named("page_count")?,
        last_page: row.named("last_page")?,
        progress: row.named("progress")?,
        missing: row.named::<i64>("missing")? == 1,
        last_opened_at: row.named("last_opened_at")?,
        tag_ids,
    })
}

#[tauri::command]
pub async fn list_recent_documents(
    state: State<'_, DatabaseState>,
) -> Result<Vec<PersistedDocument>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_documents(&connection).await
}

#[tauri::command]
pub async fn remove_recent_document(
    state: State<'_, DatabaseState>,
    document_key: String,
) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    remove_recent_document_tx(&connection, &document_key).await
}

#[tauri::command]
pub async fn clear_recent_documents(state: State<'_, DatabaseState>) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    clear_recent_documents_tx(&connection).await
}

#[tauri::command]
pub async fn save_reader_session(
    state: State<'_, DatabaseState>,
    session: PersistedReaderSession,
) -> Result<(), DbError> {
    save_reader_session_tx(&state.active.read().await.rb, &session).await
}

#[tauri::command]
pub async fn load_reader_session(
    state: State<'_, DatabaseState>,
) -> Result<Option<PersistedReaderSession>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    load_reader_session_tx(&connection).await
}

#[tauri::command]
pub async fn save_preferences(
    state: State<'_, DatabaseState>,
    preferences: serde_json::Value,
) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    save_preferences_tx(&connection, &preferences).await
}

#[tauri::command]
pub async fn load_preferences(
    state: State<'_, DatabaseState>,
) -> Result<Option<serde_json::Value>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    load_preferences_tx(&connection).await
}

#[tauri::command]
pub async fn load_cache_stats(state: State<'_, DatabaseState>) -> Result<CacheStats, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    load_cache_stats_tx(&connection).await
}

#[tauri::command]
pub async fn save_bookmark(
    state: State<'_, DatabaseState>,
    bookmark: PersistedBookmark,
) -> Result<PersistedBookmark, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    upsert_bookmark(&connection, bookmark).await
}

#[tauri::command]
pub async fn list_bookmarks(
    state: State<'_, DatabaseState>,
    document_key: String,
) -> Result<Vec<PersistedBookmark>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_bookmarks_for_document(&connection, &document_key).await
}

#[tauri::command]
pub async fn list_all_bookmarks(
    state: State<'_, DatabaseState>,
) -> Result<Vec<PersistedBookmarkRecord>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_all_bookmark_records_tx(&connection).await
}

#[tauri::command]
pub async fn load_bookmark_dashboard(
    state: State<'_, DatabaseState>,
) -> Result<BookmarkDashboard, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    load_bookmark_dashboard_tx(&connection).await
}

#[tauri::command]
pub async fn delete_bookmark(state: State<'_, DatabaseState>, id: i64) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    connection
        .exec("DELETE FROM bookmarks WHERE id = ?1", sql_params![id])
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn save_annotation(
    state: State<'_, DatabaseState>,
    annotation: PersistedAnnotation,
) -> Result<PersistedAnnotation, DbError> {
    upsert_annotation(&state.active.read().await.rb, annotation).await
}

#[tauri::command]
pub async fn list_annotations(
    state: State<'_, DatabaseState>,
    document_key: String,
) -> Result<Vec<PersistedAnnotation>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_annotations_for_document(&connection, &document_key).await
}

#[tauri::command]
pub async fn list_all_annotations(
    state: State<'_, DatabaseState>,
) -> Result<Vec<PersistedAnnotationRecord>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_all_annotation_records_tx(&connection).await
}

#[tauri::command]
pub async fn delete_annotation(state: State<'_, DatabaseState>, id: i64) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    connection
        .exec("DELETE FROM annotations WHERE id = ?1", sql_params![id])
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn set_document_favorite(
    state: State<'_, DatabaseState>,
    document_key: String,
    favorite: bool,
) -> Result<(), DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    set_document_favorite_tx(&connection, &document_key, favorite).await
}

#[tauri::command]
pub async fn list_favorite_documents(
    state: State<'_, DatabaseState>,
) -> Result<Vec<FavoriteDocument>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_favorite_documents_tx(&connection).await
}

#[tauri::command]
pub async fn create_tag(
    state: State<'_, DatabaseState>,
    input: CreateTagInput,
) -> Result<PersistedTag, DbError> {
    create_tag_tx(&state.active.read().await.rb, input).await
}

#[tauri::command]
pub async fn rename_tag(
    state: State<'_, DatabaseState>,
    id: i64,
    name: String,
) -> Result<PersistedTag, DbError> {
    rename_tag_tx(&state.active.read().await.rb, id, &name).await
}

#[tauri::command]
pub async fn delete_tag(state: State<'_, DatabaseState>, id: i64) -> Result<(), DbError> {
    delete_tag_tx(&state.active.read().await.rb, id).await
}

#[tauri::command]
pub async fn merge_tags(
    state: State<'_, DatabaseState>,
    input: MergeTagsInput,
) -> Result<PersistedTag, DbError> {
    merge_tags_tx(&state.active.read().await.rb, input).await
}

#[tauri::command]
pub async fn list_tags(state: State<'_, DatabaseState>) -> Result<Vec<PersistedTag>, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    list_tags_tx(&connection).await
}

#[tauri::command]
pub async fn load_tag_dashboard(state: State<'_, DatabaseState>) -> Result<TagDashboard, DbError> {
    let active = state.active.read().await;
    let connection = active.rb.acquire().await?;
    load_tag_dashboard_tx(&connection).await
}

#[tauri::command]
pub async fn attach_document_tag(
    state: State<'_, DatabaseState>,
    document_key: String,
    tag_id: i64,
) -> Result<(), DbError> {
    attach_document_tag_tx(&state.active.read().await.rb, &document_key, tag_id).await
}

#[tauri::command]
pub async fn detach_document_tag(
    state: State<'_, DatabaseState>,
    document_key: String,
    tag_id: i64,
) -> Result<(), DbError> {
    detach_document_tag_tx(&state.active.read().await.rb, &document_key, tag_id).await
}

#[tauri::command]
pub async fn attach_annotation_tag(
    state: State<'_, DatabaseState>,
    annotation_id: i64,
    tag_id: i64,
) -> Result<(), DbError> {
    attach_annotation_tag_tx(&state.active.read().await.rb, annotation_id, tag_id).await
}

#[tauri::command]
pub async fn detach_annotation_tag(
    state: State<'_, DatabaseState>,
    annotation_id: i64,
    tag_id: i64,
) -> Result<(), DbError> {
    detach_annotation_tag_tx(&state.active.read().await.rb, annotation_id, tag_id).await
}

pub async fn upsert_document(
    connection: &dyn Executor,
    document: &PersistedDocument,
) -> Result<(), DbError> {
    let now = now_rfc3339();

    connection
        .exec(
            r#"
        INSERT INTO documents (
            document_key, path, display_name, file_size, modified_at, page_count,
            last_opened_at, last_page, progress, missing
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        ON CONFLICT(document_key) DO UPDATE SET
            path = excluded.path,
            display_name = excluded.display_name,
            file_size = excluded.file_size,
            modified_at = excluded.modified_at,
            page_count = excluded.page_count,
            last_opened_at = excluded.last_opened_at,
            last_page = excluded.last_page,
            progress = excluded.progress,
            missing = excluded.missing,
            recent_hidden_at = NULL
        "#,
            sql_params![
                document.document_key,
                document.path,
                document.display_name,
                document.file_size,
                document.modified_at,
                document.page_count,
                now,
                document.last_page,
                document.progress,
                i64::from(document.missing),
            ],
        )
        .await?;

    Ok(())
}

pub async fn list_documents(connection: &dyn Executor) -> Result<Vec<PersistedDocument>, DbError> {
    let rows = sql::rows(
        connection,
        &format!(
            "SELECT {DOCUMENT_COLUMNS} FROM documents
         WHERE recent_hidden_at IS NULL ORDER BY documents.last_opened_at DESC"
        ),
        vec![],
    )
        .await?;

    let mut documents = Vec::with_capacity(rows.len());
    for row in rows {
        documents.push(decode_document(connection, &row).await?);
    }
    Ok(documents)
}

pub async fn remove_recent_document_tx(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<(), DbError> {
    connection
        .exec(
            "UPDATE documents SET recent_hidden_at = ?1 WHERE document_key = ?2",
            sql_params![now_rfc3339(), document_key],
        )
        .await?;

    Ok(())
}

pub async fn clear_recent_documents_tx(connection: &dyn Executor) -> Result<(), DbError> {
    connection
        .exec(
            "UPDATE documents SET recent_hidden_at = ?1 WHERE recent_hidden_at IS NULL",
            sql_params![now_rfc3339()],
        )
        .await?;

    Ok(())
}

pub async fn set_document_favorite_tx(
    connection: &dyn Executor,
    document_key: &str,
    favorite: bool,
) -> Result<(), DbError> {
    let affected = connection
        .exec(
            "UPDATE documents SET favorite = ?1 WHERE document_key = ?2",
            sql_params![i64::from(favorite), document_key],
        )
        .await?;
    if affected.rows_affected == 0 {
        return Err(DbError::NotFound);
    }

    Ok(())
}

pub async fn list_favorite_documents_tx(
    connection: &dyn Executor,
) -> Result<Vec<FavoriteDocument>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT CAST(document_key AS BLOB) AS document_key,
               CAST(display_name AS BLOB) AS display_name,
               CAST(path AS BLOB) AS path, last_page, progress, page_count, missing,
               CAST(last_opened_at AS BLOB) AS last_opened_at
        FROM documents
        WHERE favorite = 1
        ORDER BY documents.last_opened_at DESC
        "#,
        vec![],
    )
        .await?;
    let mut favorites = Vec::with_capacity(rows.len());
    for row in rows {
        let document_key: String = row.named("document_key")?;
        let tag_ids = list_document_tag_ids_tx(connection, &document_key).await?;
        favorites.push(FavoriteDocument {
            document_key,
            display_name: row.named("display_name")?,
            path: row.named("path")?,
            last_page: row.named("last_page")?,
            progress: row.named("progress")?,
            page_count: row.named("page_count")?,
            missing: row.named::<i64>("missing")? == 1,
            last_opened_at: row.named("last_opened_at")?,
            tag_ids,
        });
    }
    Ok(favorites)
}

pub async fn save_reader_session_tx(
    rb: &RBatis,
    session: &PersistedReaderSession,
) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;

    let result = async {
        let now = now_rfc3339();
        let active_document_id = match &session.active_document_key {
            Some(document_key) => document_id_for_key(connection, document_key).await?,
            None => None,
        };

        connection.exec("DELETE FROM session_tabs", vec![]).await?;
        connection.exec("DELETE FROM sessions", vec![]).await?;
        let inserted = connection
            .exec(
                r#"
            INSERT INTO sessions (active_document_id, sidebar_open, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4)
            "#,
                sql_params![
                    active_document_id,
                    i64::from(session.sidebar_open),
                    now,
                    now
                ],
            )
            .await?;
        let session_id = inserted_id(inserted)?;

        for tab in &session.tabs {
            if let Some(document_id) = document_id_for_key(connection, &tab.document_key).await? {
                connection
                    .exec(
                        r#"
                    INSERT INTO session_tabs (
                        session_id, document_id, tab_order, page, zoom, history_json, updated_at
                    )
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                    "#,
                        sql_params![
                            session_id,
                            document_id,
                            tab.tab_order,
                            tab.page,
                            tab.zoom,
                            serde_json::to_string(&tab.history)?,
                            now,
                        ],
                    )
                    .await?;
            }
        }

        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn load_reader_session_tx(
    connection: &dyn Executor,
) -> Result<Option<PersistedReaderSession>, DbError> {
    let Some(row) = sql::optional(
        connection,
        r#"
        SELECT s.id, CAST(d.document_key AS BLOB) AS document_key, s.sidebar_open
        FROM sessions s
        LEFT JOIN documents d ON d.id = s.active_document_id
        ORDER BY s.updated_at DESC
        LIMIT 1
        "#,
        vec![],
    )
        .await?
    else {
        return Ok(None);
    };

    let session_id: i64 = row.named("id")?;
    let rows = sql::rows(
        connection,
        r#"
        SELECT CAST(d.document_key AS BLOB) AS document_key, st.tab_order, st.page, st.zoom,
               CAST(st.history_json AS BLOB) AS history_json
        FROM session_tabs st
        JOIN documents d ON d.id = st.document_id
        WHERE st.session_id = ?1
        ORDER BY st.tab_order ASC
        "#,
        sql_params![session_id],
    )
        .await?;
    let tabs = rows
        .into_iter()
        .map(|row| {
            Ok(PersistedSessionTab {
                document_key: row.named("document_key")?,
                tab_order: row.named("tab_order")?,
                page: row.named("page")?,
                zoom: row.named("zoom")?,
                history: decode_json_text(&row.named::<String>("history_json")?, 4)?,
            })
        })
        .collect::<Result<Vec<_>, DbError>>()?;

    Ok(Some(PersistedReaderSession {
        active_document_key: row.named("document_key")?,
        sidebar_open: row.named::<i64>("sidebar_open")? == 1,
        tabs,
    }))
}

fn decode_json_text<T: serde::de::DeserializeOwned>(
    text: &str,
    column: usize,
) -> Result<T, DbError> {
    serde_json::from_str(text).map_err(|error| {
        DbError::Rbatis(rbatis::Error::from(format!(
            "Conversion error from type Text at index: {column}, {error}"
        )))
    })
}

pub async fn save_preferences_tx(
    connection: &dyn Executor,
    preferences: &serde_json::Value,
) -> Result<(), DbError> {
    let now = now_rfc3339();
    connection
        .exec(
            r#"
        INSERT INTO preferences (key, value_json, updated_at)
        VALUES (?1, ?2, ?3)
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at
        "#,
            sql_params![
                READER_PREFERENCES_KEY,
                serde_json::to_string(preferences)?,
                now,
            ],
        )
        .await?;

    Ok(())
}

pub async fn load_preferences_tx(
    connection: &dyn Executor,
) -> Result<Option<serde_json::Value>, DbError> {
    let row = sql::optional(
        connection,
        "SELECT CAST(value_json AS BLOB) AS value_json FROM preferences WHERE key = ?1 LIMIT 1",
        sql_params![READER_PREFERENCES_KEY],
    )
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let value_json: String = row.named("value_json")?;
    Ok(Some(serde_json::from_str(&value_json)?))
}

pub async fn load_cache_stats_tx(connection: &dyn Executor) -> Result<CacheStats, DbError> {
    let row = sql::one(connection,
                       "SELECT COALESCE(SUM(file_size), 0) AS used_bytes, COUNT(*) AS file_count FROM cache_entries",
                       vec![],
    ).await?;
    Ok(CacheStats {
        used_bytes: row.named("used_bytes")?,
        total_bytes: DEFAULT_CACHE_TOTAL_BYTES,
        file_count: row.named("file_count")?,
    })
}

async fn document_id_for_key(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Option<i64>, DbError> {
    let row = sql::optional(
        connection,
        "SELECT id FROM documents WHERE document_key = ?1",
        sql_params![document_key],
    )
        .await?;
    Ok(row.map(|row| row.named("id")).transpose()?)
}

async fn require_document_key(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<(), DbError> {
    document_id_for_key(connection, document_key)
        .await?
        .ok_or(DbError::NotFound)?;
    Ok(())
}

async fn require_annotation_id(
    connection: &dyn Executor,
    annotation_id: i64,
) -> Result<(), DbError> {
    sql::optional(
        connection,
        "SELECT 1 FROM annotations WHERE id = ?1",
        sql_params![annotation_id],
    )
        .await?
        .ok_or(DbError::NotFound)?;
    Ok(())
}

fn normalize_bookmark_note(note: Option<String>) -> Option<String> {
    note.map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub async fn upsert_bookmark(
    connection: &dyn Executor,
    mut bookmark: PersistedBookmark,
) -> Result<PersistedBookmark, DbError> {
    bookmark.note = normalize_bookmark_note(bookmark.note.take());

    if let Some(id) = bookmark.id {
        connection
            .exec(
                r#"
            UPDATE bookmarks
            SET document_key = ?1, page = ?2, title = ?3, note = ?4,
                created_at = ?5, updated_at = ?6
            WHERE id = ?7
            "#,
                sql_params![
                    bookmark.document_key,
                    bookmark.page,
                    bookmark.title,
                    bookmark.note,
                    bookmark.created_at,
                    bookmark.updated_at,
                    id,
                ],
            )
            .await?;
        return Ok(bookmark);
    }

    let inserted = connection
        .exec(
            r#"
        INSERT INTO bookmarks (document_key, page, title, note, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        "#,
            sql_params![
                bookmark.document_key,
                bookmark.page,
                bookmark.title,
                bookmark.note,
                bookmark.created_at,
                bookmark.updated_at,
            ],
        )
        .await?;

    Ok(PersistedBookmark {
        id: Some(inserted_id(inserted)?),
        ..bookmark
    })
}

fn inserted_id(result: rbatis::rbdc::db::ExecResult) -> Result<i64, DbError> {
    Ok(sql::SqlValue::from_sql(&result.last_insert_id)?)
}

pub async fn list_bookmarks_for_document(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Vec<PersistedBookmark>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT id, CAST(document_key AS BLOB) AS document_key, page,
               CAST(title AS BLOB) AS title, CAST(note AS BLOB) AS note,
               CAST(created_at AS BLOB) AS created_at, CAST(updated_at AS BLOB) AS updated_at
        FROM bookmarks
        WHERE bookmarks.document_key = ?1
        ORDER BY page ASC, bookmarks.title ASC
        "#,
        sql_params![document_key],
    )
        .await?;
    rows.iter().map(decode_bookmark).collect()
}

fn decode_bookmark(row: &sql::Row) -> Result<PersistedBookmark, DbError> {
    Ok(PersistedBookmark {
        id: Some(row.named("id")?),
        document_key: row.named("document_key")?,
        page: row.named("page")?,
        title: row.named("title")?,
        note: row.named("note")?,
        created_at: row.named("created_at")?,
        updated_at: row.named("updated_at")?,
    })
}

pub async fn list_all_bookmark_records_tx(
    connection: &dyn Executor,
) -> Result<Vec<PersistedBookmarkRecord>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT b.id, CAST(b.document_key AS BLOB) AS document_key,
               CAST(d.display_name AS BLOB) AS display_name, CAST(d.path AS BLOB) AS path,
               COALESCE(d.missing, 1) AS missing, b.page, CAST(b.title AS BLOB) AS title,
               CAST(b.note AS BLOB) AS note, CAST(b.created_at AS BLOB) AS created_at,
               CAST(b.updated_at AS BLOB) AS updated_at
        FROM bookmarks b
        LEFT JOIN documents d ON d.document_key = b.document_key
        ORDER BY COALESCE(d.display_name, b.document_key) COLLATE NOCASE ASC,
                 b.page ASC, b.title ASC
        "#,
        vec![],
    )
        .await?;
    rows.into_iter()
        .map(|row| {
            let bookmark = decode_bookmark(&row)?;
            Ok(PersistedBookmarkRecord {
                id: bookmark.id,
                document_key: bookmark.document_key,
                document_display_name: row.named("display_name")?,
                document_path: row.named("path")?,
                document_missing: row.named::<i64>("missing")? != 0,
                page: bookmark.page,
                title: bookmark.title,
                note: bookmark.note,
                created_at: bookmark.created_at,
                updated_at: bookmark.updated_at,
            })
        })
        .collect()
}

pub async fn load_bookmark_dashboard_tx(
    connection: &dyn Executor,
) -> Result<BookmarkDashboard, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT b.id, CAST(b.document_key AS BLOB) AS document_key, b.page,
               CAST(b.title AS BLOB) AS title, CAST(b.note AS BLOB) AS note,
               CAST(b.created_at AS BLOB) AS created_at, CAST(b.updated_at AS BLOB) AS updated_at,
               CAST(COALESCE(d.display_name, b.document_key) AS BLOB) AS display_name,
               CAST(d.path AS BLOB) AS path,
               CASE WHEN d.document_key IS NULL OR d.missing != 0 THEN 1 ELSE 0 END AS missing,
               d.file_size, d.page_count
        FROM bookmarks b
        LEFT JOIN documents d ON d.document_key = b.document_key
        ORDER BY COALESCE(d.display_name, b.document_key) COLLATE NOCASE ASC,
                 b.document_key ASC,
                 b.page ASC,
                 b.title COLLATE NOCASE ASC,
                 b.id ASC
        "#,
        vec![],
    )
        .await?;

    let mut groups: Vec<BookmarkDashboardGroup> = Vec::new();
    for row in rows {
        let bookmark = decode_bookmark(&row)?;
        if let Some(group) = groups
            .last_mut()
            .filter(|group| group.document.document_key == bookmark.document_key)
        {
            group.bookmarks.push(bookmark);
            group.bookmark_count += 1;
        } else {
            groups.push(BookmarkDashboardGroup {
                document: BookmarkDashboardDocument {
                    document_key: bookmark.document_key.clone(),
                    display_name: row.named("display_name")?,
                    path: row.named("path")?,
                    missing: row.named::<i64>("missing")? != 0,
                    file_size: row.named("file_size")?,
                    page_count: row.named("page_count")?,
                },
                bookmark_count: 1,
                bookmarks: vec![bookmark],
            });
        }
    }
    Ok(BookmarkDashboard {
        total_bookmarks: groups.iter().map(|group| group.bookmark_count).sum(),
        groups,
    })
}

pub async fn upsert_annotation(
    rb: &RBatis,
    annotation: PersistedAnnotation,
) -> Result<PersistedAnnotation, DbError> {
    let areas_json = serde_json::to_string(&annotation.areas)?;
    let replacement_tag_ids = annotation.tag_ids.clone();

    let tx = sql::begin(rb).await?;
    let connection = &tx;

    let result = async {
        let id = if let Some(id) = annotation.id {
            let affected = connection
                .exec(
                    r#"
                UPDATE annotations
                SET document_key = ?1, page = ?2, type = ?3, color = ?4, text = ?5,
                    quote = ?6, areas_json = ?7, created_at = ?8, updated_at = ?9
                WHERE id = ?10
                "#,
                    sql_params![
                        &annotation.document_key,
                        annotation.page,
                        &annotation.r#type,
                        &annotation.color,
                        &annotation.text,
                        &annotation.quote,
                        &areas_json,
                        &annotation.created_at,
                        &annotation.updated_at,
                        id,
                    ],
                )
                .await?;

            if affected.rows_affected == 0 {
                return Err(DbError::NotFound);
            }

            id
        } else {
            let inserted = connection
                .exec(
                    r#"
                INSERT INTO annotations (
                    document_key, page, type, color, text, quote, areas_json, created_at, updated_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                "#,
                    sql_params![
                        &annotation.document_key,
                        annotation.page,
                        &annotation.r#type,
                        &annotation.color,
                        &annotation.text,
                        &annotation.quote,
                        &areas_json,
                        &annotation.created_at,
                        &annotation.updated_at,
                    ],
                )
                .await?;
            inserted_id(inserted)?
        };

        if let Some(tag_ids) = replacement_tag_ids.as_ref() {
            replace_annotation_tag_ids_tx(connection, id, tag_ids).await?;
        }

        Ok(PersistedAnnotation {
            id: Some(id),
            tag_ids: Some(list_annotation_tag_ids_tx(connection, id).await?),
            ..annotation
        })
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn list_annotations_for_document(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Vec<PersistedAnnotation>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT id, CAST(document_key AS BLOB) AS document_key, page,
               CAST(type AS BLOB) AS type, CAST(color AS BLOB) AS color,
               CAST(text AS BLOB) AS text, CAST(quote AS BLOB) AS quote,
               CAST(areas_json AS BLOB) AS areas_json, CAST(created_at AS BLOB) AS created_at,
               CAST(updated_at AS BLOB) AS updated_at
        FROM annotations
        WHERE annotations.document_key = ?1
        ORDER BY page ASC, annotations.created_at ASC
        "#,
        sql_params![document_key],
    )
        .await?;
    let mut annotations = Vec::with_capacity(rows.len());
    for row in rows {
        annotations.push(decode_annotation(connection, &row, 7).await?);
    }
    Ok(annotations)
}

async fn decode_annotation(
    connection: &dyn Executor,
    row: &sql::Row,
    json_column: usize,
) -> Result<PersistedAnnotation, DbError> {
    let id = row.named("id")?;
    Ok(PersistedAnnotation {
        id: Some(id),
        document_key: row.named("document_key")?,
        page: row.named("page")?,
        r#type: row.named("type")?,
        color: row.named("color")?,
        text: row.named("text")?,
        quote: row.named("quote")?,
        areas: decode_json_text(&row.named::<String>("areas_json")?, json_column)?,
        tag_ids: Some(list_annotation_tag_ids_tx(connection, id).await?),
        created_at: row.named("created_at")?,
        updated_at: row.named("updated_at")?,
    })
}

pub async fn list_all_annotation_records_tx(
    connection: &dyn Executor,
) -> Result<Vec<PersistedAnnotationRecord>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT a.id, CAST(a.document_key AS BLOB) AS document_key,
               CAST(d.display_name AS BLOB) AS display_name, CAST(d.path AS BLOB) AS path,
               COALESCE(d.missing, 1) AS missing, a.page, CAST(a.type AS BLOB) AS type,
               CAST(a.color AS BLOB) AS color, CAST(a.text AS BLOB) AS text,
               CAST(a.quote AS BLOB) AS quote, CAST(a.areas_json AS BLOB) AS areas_json,
               CAST(a.created_at AS BLOB) AS created_at, CAST(a.updated_at AS BLOB) AS updated_at
        FROM annotations a
        LEFT JOIN documents d ON d.document_key = a.document_key
        ORDER BY COALESCE(d.display_name, a.document_key) COLLATE NOCASE ASC,
                 a.page ASC, a.created_at ASC
        "#,
        vec![],
    )
        .await?;
    let mut annotations = Vec::with_capacity(rows.len());
    for row in rows {
        let annotation = decode_annotation(connection, &row, 10).await?;
        annotations.push(PersistedAnnotationRecord {
            id: annotation.id,
            document_key: annotation.document_key,
            document_display_name: row.named("display_name")?,
            document_path: row.named("path")?,
            document_missing: row.named::<i64>("missing")? == 1,
            page: annotation.page,
            r#type: annotation.r#type,
            color: annotation.color,
            text: annotation.text,
            quote: annotation.quote,
            areas: annotation.areas,
            tag_ids: annotation.tag_ids,
            created_at: annotation.created_at,
            updated_at: annotation.updated_at,
        });
    }
    Ok(annotations)
}

async fn list_annotation_tag_ids_tx(
    connection: &dyn Executor,
    annotation_id: i64,
) -> Result<Vec<i64>, DbError> {
    let rows = sql::rows(
        connection,
        "SELECT tag_id FROM annotation_tags WHERE annotation_id = ?1 ORDER BY tag_id ASC",
        sql_params![annotation_id],
    )
        .await?;
    Ok(rows
        .iter()
        .map(|row| row.named("tag_id"))
        .collect::<Result<Vec<_>, _>>()?)
}

pub async fn create_tag_tx(rb: &RBatis, input: CreateTagInput) -> Result<PersistedTag, DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let now = now_rfc3339();
        let inserted = connection
            .exec(
                r#"
            INSERT INTO tags (name, color, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4)
            "#,
                sql_params![input.name, input.color, now, now],
            )
            .await?;

        let tag = tag_by_id(connection, inserted_id(inserted)?).await?;
        log_tag_activity_tx(
            connection,
            &tag,
            "create",
            Some("tag"),
            Some(tag.id.to_string()),
            Some(tag.name.clone()),
            serde_json::json!({}),
        )
            .await?;
        Ok(tag)
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn rename_tag_tx(rb: &RBatis, id: i64, name: &str) -> Result<PersistedTag, DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let old_tag = tag_by_id(connection, id).await?;
        connection
            .exec(
                "UPDATE tags SET name = ?1, updated_at = ?2 WHERE id = ?3",
                sql_params![name, now_rfc3339(), id],
            )
            .await?;

        let renamed_tag = tag_by_id(connection, id).await?;
        log_tag_activity_tx(
            connection,
            &renamed_tag,
            "rename",
            Some("tag"),
            Some(id.to_string()),
            Some(renamed_tag.name.clone()),
            serde_json::json!({ "oldName": old_tag.name, "newName": renamed_tag.name }),
        )
            .await?;
        Ok(renamed_tag)
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn delete_tag_tx(rb: &RBatis, id: i64) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let tag = tag_by_id(connection, id).await?;
        connection
            .exec(
                "DELETE FROM annotation_tags WHERE tag_id = ?1",
                sql_params![id],
            )
            .await?;
        connection
            .exec(
                "DELETE FROM document_tags WHERE tag_id = ?1",
                sql_params![id],
            )
            .await?;
        connection
            .exec("DELETE FROM tags WHERE id = ?1", sql_params![id])
            .await?;
        insert_tag_activity_tx(
            connection,
            TagActivityInput {
                tag_id: None,
                tag_name: tag.name,
                action: "delete",
                target_type: Some("tag"),
                target_id: Some(id.to_string()),
                target_label: None,
                metadata: serde_json::json!({ "deletedTagId": id }),
            },
        )
            .await?;
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn merge_tags_tx(rb: &RBatis, input: MergeTagsInput) -> Result<PersistedTag, DbError> {
    if input.source_tag_id == input.target_tag_id {
        return tag_by_id(rb, input.target_tag_id).await;
    }

    let tx = sql::begin(rb).await?;
    let connection = &tx;

    let result = async {
        let now = now_rfc3339();
        tag_by_id(connection, input.source_tag_id).await?;
        tag_by_id(connection, input.target_tag_id).await?;
        connection
            .exec(
                r#"
            INSERT OR IGNORE INTO document_tags (document_key, tag_id, created_at)
            SELECT document_key, ?1, ?2
            FROM document_tags
            WHERE tag_id = ?3
            "#,
                sql_params![input.target_tag_id, now, input.source_tag_id],
            )
            .await?;
        connection
            .exec(
                r#"
            INSERT OR IGNORE INTO annotation_tags (annotation_id, tag_id, created_at)
            SELECT annotation_id, ?1, ?2
            FROM annotation_tags
            WHERE tag_id = ?3
            "#,
                sql_params![input.target_tag_id, now, input.source_tag_id],
            )
            .await?;
        connection
            .exec(
                "DELETE FROM document_tags WHERE tag_id = ?1",
                sql_params![input.source_tag_id],
            )
            .await?;
        connection
            .exec(
                "DELETE FROM annotation_tags WHERE tag_id = ?1",
                sql_params![input.source_tag_id],
            )
            .await?;
        connection
            .exec(
                "DELETE FROM tags WHERE id = ?1",
                sql_params![input.source_tag_id],
            )
            .await?;
        connection
            .exec(
                "UPDATE tags SET updated_at = ?1 WHERE id = ?2",
                sql_params![now, input.target_tag_id],
            )
            .await?;

        let merged_tag = tag_by_id(connection, input.target_tag_id).await?;
        log_tag_activity_tx(
            connection,
            &merged_tag,
            "merge",
            Some("tag"),
            Some(input.source_tag_id.to_string()),
            None,
            serde_json::json!({
                "sourceTagId": input.source_tag_id,
                "targetTagId": input.target_tag_id
            }),
        )
            .await?;
        Ok(merged_tag)
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn list_tags_tx(connection: &dyn Executor) -> Result<Vec<PersistedTag>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT t.id, CAST(t.name AS BLOB) AS name, CAST(t.color AS BLOB) AS color,
               count(DISTINCT dt.document_key) AS document_count,
               count(DISTINCT at.annotation_id) AS annotation_count,
               CAST(t.created_at AS BLOB) AS created_at, CAST(t.updated_at AS BLOB) AS updated_at
        FROM tags t
        LEFT JOIN document_tags dt ON dt.tag_id = t.id
        LEFT JOIN annotation_tags at ON at.tag_id = t.id
        GROUP BY t.id, t.name, t.color, t.created_at, t.updated_at
        ORDER BY t.name ASC
        "#,
        vec![],
    )
        .await?;
    rows.iter().map(decode_tag).collect()
}

fn decode_tag(row: &sql::Row) -> Result<PersistedTag, DbError> {
    Ok(PersistedTag {
        id: row.named("id")?,
        name: row.named("name")?,
        color: row.named("color")?,
        document_count: row.named("document_count")?,
        annotation_count: row.named("annotation_count")?,
        created_at: row.named("created_at")?,
        updated_at: row.named("updated_at")?,
    })
}

pub async fn load_tag_dashboard_tx(connection: &dyn Executor) -> Result<TagDashboard, DbError> {
    let tags = list_tag_dashboard_rows_tx(connection).await?;
    let overview = TagDashboardOverview {
        total_tags: tags.len() as i64,
        active_tags: tags.iter().filter(|tag| tag.usage_count > 0).count() as i64,
        total_usage: tags.iter().map(|tag| tag.usage_count).sum(),
        orphan_tags: tags.iter().filter(|tag| tag.usage_count == 0).count() as i64,
    };
    let mut details = Vec::with_capacity(tags.len());
    for tag in &tags {
        details.push(load_tag_dashboard_detail_tx(connection, tag.clone()).await?);
    }
    let recommendations = build_tag_recommendations(&tags);
    Ok(TagDashboard {
        overview,
        tags,
        details,
        recommendations,
    })
}

async fn list_tag_dashboard_rows_tx(
    connection: &dyn Executor,
) -> Result<Vec<TagDashboardTagRow>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT t.id, CAST(t.name AS BLOB) AS name, CAST(t.color AS BLOB) AS color,
               count(DISTINCT dt.document_key) AS document_count,
               count(DISTINCT at.annotation_id) AS annotation_count,
               CAST(max(COALESCE(tal.created_at, t.updated_at)) AS BLOB) AS recent_used_at,
               CAST(t.created_at AS BLOB) AS created_at, CAST(t.updated_at AS BLOB) AS updated_at
        FROM tags t
        LEFT JOIN document_tags dt ON dt.tag_id = t.id
        LEFT JOIN annotation_tags at ON at.tag_id = t.id
        LEFT JOIN tag_activity_log tal ON tal.tag_id = t.id
        GROUP BY t.id, t.name, t.color, t.created_at, t.updated_at
        ORDER BY max(COALESCE(tal.created_at, t.updated_at)) DESC, t.name COLLATE NOCASE ASC
        "#,
        vec![],
    )
        .await?;
    rows.into_iter()
        .map(|row| {
            let tag = decode_tag(&row)?;
            Ok(TagDashboardTagRow {
                id: tag.id,
                description: format!("{} 相关文献与批注", tag.name),
                name: tag.name,
                color: tag.color,
                usage_count: tag.document_count + tag.annotation_count,
                document_count: tag.document_count,
                annotation_count: tag.annotation_count,
                recent_used_at: row.named("recent_used_at")?,
                created_at: tag.created_at,
                updated_at: tag.updated_at,
            })
        })
        .collect()
}

async fn load_tag_dashboard_detail_tx(
    connection: &dyn Executor,
    tag: TagDashboardTagRow,
) -> Result<TagDashboardDetail, DbError> {
    let documents = list_tag_documents_tx(connection, tag.id).await?;
    let folder_distribution = build_folder_distribution(&documents);
    let activities = list_tag_activities_tx(connection, tag.id, &tag.name).await?;

    Ok(TagDashboardDetail {
        tag,
        documents,
        folder_distribution,
        activities,
    })
}

async fn list_tag_documents_tx(
    connection: &dyn Executor,
    tag_id: i64,
) -> Result<Vec<TagDashboardDocument>, DbError> {
    let rows = sql::rows(connection, r#"
        SELECT CAST(d.document_key AS BLOB) AS document_key,
               CAST(d.display_name AS BLOB) AS display_name, CAST(d.path AS BLOB) AS path,
               d.missing, d.page_count,
               CAST(d.last_opened_at AS BLOB) AS last_opened_at, count(*) AS relation_count
        FROM documents d
        JOIN (
            SELECT document_key FROM document_tags WHERE tag_id = ?1
            UNION ALL
            SELECT a.document_key FROM annotations a
            JOIN annotation_tags at ON at.annotation_id = a.id
            WHERE at.tag_id = ?1
        ) r ON r.document_key = d.document_key
        GROUP BY d.document_key, d.display_name, d.path, d.missing, d.page_count, d.last_opened_at
        ORDER BY COALESCE(d.last_opened_at, '') DESC, relation_count DESC, d.display_name COLLATE NOCASE ASC
        LIMIT 6
        "#, sql_params![tag_id]).await?;
    rows.into_iter()
        .map(|row| {
            Ok(TagDashboardDocument {
                document_key: row.named("document_key")?,
                display_name: row.named("display_name")?,
                path: row.named("path")?,
                missing: row.named::<i64>("missing")? != 0,
                page_count: row.named("page_count")?,
                last_opened_at: row.named("last_opened_at")?,
                relation_count: row.named("relation_count")?,
            })
        })
        .collect()
}

fn build_folder_distribution(documents: &[TagDashboardDocument]) -> Vec<TagFolderDistribution> {
    let mut counts = std::collections::BTreeMap::<String, i64>::new();
    for document in documents {
        let folder = document
            .path
            .as_ref()
            .and_then(|path| Path::new(path).parent())
            .map(|path| path.to_string_lossy().to_string())
            .filter(|folder| !folder.is_empty())
            .unwrap_or_else(|| "未知位置".to_string());
        *counts.entry(folder).or_insert(0) += 1;
    }

    let total: i64 = counts.values().sum();
    let colors = ["#2563eb", "#06b6d4", "#f59e0b", "#ec4899", "#94a3b8"];
    counts
        .into_iter()
        .enumerate()
        .map(|(index, (folder, count))| TagFolderDistribution {
            folder,
            count,
            percent: if total == 0 {
                0
            } else {
                (count * 100 / total).max(1)
            },
            color: colors[index % colors.len()].to_string(),
        })
        .collect()
}

async fn list_tag_activities_tx(
    connection: &dyn Executor,
    tag_id: i64,
    tag_name: &str,
) -> Result<Vec<TagActivityRecord>, DbError> {
    let rows = sql::rows(
        connection,
        r#"
        SELECT id, tag_id, CAST(tag_name AS BLOB) AS tag_name, CAST(action AS BLOB) AS action,
               CAST(target_type AS BLOB) AS target_type, CAST(target_id AS BLOB) AS target_id,
               CAST(target_label AS BLOB) AS target_label, CAST(created_at AS BLOB) AS created_at
        FROM tag_activity_log
        WHERE tag_id = ?1 OR tag_activity_log.tag_name = ?2
        ORDER BY tag_activity_log.created_at DESC, id DESC
        LIMIT 8
        "#,
        sql_params![tag_id, tag_name],
    )
        .await?;
    rows.into_iter()
        .map(|row| {
            Ok(TagActivityRecord {
                id: row.named("id")?,
                tag_id: row.named("tag_id")?,
                tag_name: row.named("tag_name")?,
                action: row.named("action")?,
                target_type: row.named("target_type")?,
                target_id: row.named("target_id")?,
                target_label: row.named("target_label")?,
                created_at: row.named("created_at")?,
            })
        })
        .collect()
}

fn build_tag_recommendations(tags: &[TagDashboardTagRow]) -> Vec<TagDashboardRecommendation> {
    let mut recommendations = Vec::new();
    let orphan_ids: Vec<i64> = tags
        .iter()
        .filter(|tag| tag.usage_count == 0)
        .map(|tag| tag.id)
        .collect();
    if !orphan_ids.is_empty() {
        recommendations.push(TagDashboardRecommendation {
            id: "orphan-tags".to_string(),
            title: format!("发现 {} 个孤立标签", orphan_ids.len()),
            description: "这些标签尚未关联文档或批注，可考虑删除或合并。".to_string(),
            tag_ids: orphan_ids,
            severity: "warning".to_string(),
        });
    }

    let low_usage_ids: Vec<i64> = tags
        .iter()
        .filter(|tag| tag.usage_count > 0 && tag.usage_count <= 2)
        .map(|tag| tag.id)
        .collect();
    if !low_usage_ids.is_empty() {
        recommendations.push(TagDashboardRecommendation {
            id: "low-usage-tags".to_string(),
            title: format!("发现 {} 个低频标签", low_usage_ids.len()),
            description: "低频标签可能适合与相近主题合并。".to_string(),
            tag_ids: low_usage_ids,
            severity: "info".to_string(),
        });
    }

    recommendations
}

pub async fn attach_document_tag_tx(
    rb: &RBatis,
    document_key: &str,
    tag_id: i64,
) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let tag = tag_by_id(connection, tag_id).await?;
        require_document_key(connection, document_key).await?;
        connection
            .exec(
                r#"
            INSERT OR IGNORE INTO document_tags (document_key, tag_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
                sql_params![document_key, tag_id, now_rfc3339()],
            )
            .await?;
        log_tag_activity_tx(
            connection,
            &tag,
            "attach_document",
            Some("document"),
            Some(document_key.to_string()),
            document_display_name_tx(connection, document_key).await?,
            serde_json::json!({}),
        )
            .await?;
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn detach_document_tag_tx(
    rb: &RBatis,
    document_key: &str,
    tag_id: i64,
) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let tag = tag_by_id(connection, tag_id).await?;
        connection
            .exec(
                "DELETE FROM document_tags WHERE document_key = ?1 AND tag_id = ?2",
                sql_params![document_key, tag_id],
            )
            .await?;
        log_tag_activity_tx(
            connection,
            &tag,
            "detach_document",
            Some("document"),
            Some(document_key.to_string()),
            document_display_name_tx(connection, document_key).await?,
            serde_json::json!({}),
        )
            .await?;
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

pub async fn attach_annotation_tag_tx(
    rb: &RBatis,
    annotation_id: i64,
    tag_id: i64,
) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let tag = tag_by_id(connection, tag_id).await?;
        require_annotation_id(connection, annotation_id).await?;
        connection
            .exec(
                r#"
            INSERT OR IGNORE INTO annotation_tags (annotation_id, tag_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
                sql_params![annotation_id, tag_id, now_rfc3339()],
            )
            .await?;
        log_tag_activity_tx(
            connection,
            &tag,
            "attach_annotation",
            Some("annotation"),
            Some(annotation_id.to_string()),
            None,
            serde_json::json!({}),
        )
            .await?;
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

async fn list_document_tag_ids_tx(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Vec<i64>, DbError> {
    let rows = sql::rows(
        connection,
        "SELECT tag_id FROM document_tags WHERE document_key = ?1 ORDER BY tag_id ASC",
        sql_params![document_key],
    )
        .await?;
    Ok(rows
        .iter()
        .map(|row| row.named("tag_id"))
        .collect::<Result<Vec<_>, _>>()?)
}

async fn replace_annotation_tag_ids_tx(
    connection: &dyn Executor,
    annotation_id: i64,
    tag_ids: &[i64],
) -> Result<(), DbError> {
    require_annotation_id(connection, annotation_id).await?;
    for tag_id in tag_ids {
        tag_by_id(connection, *tag_id).await?;
    }

    connection
        .exec(
            "DELETE FROM annotation_tags WHERE annotation_id = ?1",
            sql_params![annotation_id],
        )
        .await?;

    for tag_id in tag_ids {
        connection
            .exec(
                r#"
            INSERT OR IGNORE INTO annotation_tags (annotation_id, tag_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
                sql_params![annotation_id, tag_id, now_rfc3339()],
            )
            .await?;
    }

    Ok(())
}

pub async fn detach_annotation_tag_tx(
    rb: &RBatis,
    annotation_id: i64,
    tag_id: i64,
) -> Result<(), DbError> {
    let tx = sql::begin(rb).await?;
    let connection = &tx;
    let result = async {
        let tag = tag_by_id(connection, tag_id).await?;
        connection
            .exec(
                "DELETE FROM annotation_tags WHERE annotation_id = ?1 AND tag_id = ?2",
                sql_params![annotation_id, tag_id],
            )
            .await?;
        log_tag_activity_tx(
            connection,
            &tag,
            "detach_annotation",
            Some("annotation"),
            Some(annotation_id.to_string()),
            None,
            serde_json::json!({}),
        )
            .await?;
        Ok(())
    }
        .await;
    sql::finish(&tx, result).await
}

async fn insert_tag_activity_tx(
    connection: &dyn Executor,
    input: TagActivityInput,
) -> Result<(), DbError> {
    connection
        .exec(
            r#"
        INSERT INTO tag_activity_log (
            tag_id, tag_name, action, target_type, target_id,
            target_label, metadata_json, created_at
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        "#,
            sql_params![
                input.tag_id,
                input.tag_name,
                input.action,
                input.target_type,
                input.target_id,
                input.target_label,
                input.metadata.to_string(),
                now_rfc3339(),
            ],
        )
        .await?;
    Ok(())
}

async fn log_tag_activity_tx(
    connection: &dyn Executor,
    tag: &PersistedTag,
    action: &'static str,
    target_type: Option<&'static str>,
    target_id: Option<String>,
    target_label: Option<String>,
    metadata: serde_json::Value,
) -> Result<(), DbError> {
    insert_tag_activity_tx(
        connection,
        TagActivityInput {
            tag_id: Some(tag.id),
            tag_name: tag.name.clone(),
            action,
            target_type,
            target_id,
            target_label,
            metadata,
        },
    )
        .await
}

async fn document_display_name_tx(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Option<String>, DbError> {
    let row = sql::optional(
        connection,
        "SELECT CAST(display_name AS BLOB) AS display_name FROM documents WHERE document_key = ?1",
        sql_params![document_key],
    )
        .await?;
    Ok(row.map(|row| row.named("display_name")).transpose()?)
}

async fn tag_by_id(connection: &dyn Executor, id: i64) -> Result<PersistedTag, DbError> {
    let row = sql::optional(
        connection,
        r#"
        SELECT t.id, CAST(t.name AS BLOB) AS name, CAST(t.color AS BLOB) AS color,
               (SELECT count(*) FROM document_tags WHERE tag_id = t.id) AS document_count,
               (SELECT count(*) FROM annotation_tags WHERE tag_id = t.id) AS annotation_count,
               CAST(t.created_at AS BLOB) AS created_at, CAST(t.updated_at AS BLOB) AS updated_at
        FROM tags t
        WHERE t.id = ?1
        "#,
        sql_params![id],
    )
        .await?
        .ok_or(DbError::NotFound)?;
    decode_tag(&row)
}

fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn migrated_test_connection() -> RBatis {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");
        connection
    }

    fn outline_item(title: &str, page: Option<i64>, depth: u32) -> PersistedPdfOutlineItem {
        PersistedPdfOutlineItem {
            title: title.to_owned(),
            page,
            depth,
        }
    }

    #[tokio::test]
    async fn pdf_outline_override_migrates_existing_database() {
        let connection = open_memory().await;
        sql::script(
            &connection,
            "CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
        )
        .await
        .unwrap();
        for migration in &MIGRATIONS[..12] {
            apply_migration(&connection, migration).await.unwrap();
        }
        let document = test_document("desktop:/legacy.pdf", "Legacy PDF");
        upsert_document(&connection, &document).await.unwrap();
        assert!(!table_exists(&connection, "pdf_outline_overrides")
            .await
            .unwrap());

        apply_migrations(&connection).await.unwrap();
        apply_migrations(&connection).await.unwrap();

        assert!(table_exists(&connection, "pdf_outline_overrides")
            .await
            .unwrap());
        assert_eq!(
            load_pdf_outline_override_tx(&connection, &document.document_key)
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            get_document_tx(&connection, &document.document_key)
                .await
                .unwrap()
                .unwrap()
                .display_name,
            document.display_name
        );
        let migration_count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM schema_migrations WHERE version = '013_pdf_outline_overrides'",
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(migration_count, 1);
    }

    #[tokio::test]
    async fn pdf_outline_override_round_trips_per_document_and_distinguishes_empty_from_reset() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("outline.sqlite3");
        let connection = open_database(&path).await.unwrap();
        let mut document = test_document("desktop:/论文.pdf", "论文");
        let key = document.document_key.clone();
        let other_key = "browser:another.pdf:100:0";
        let original = vec![
            outline_item("第一章", Some(3), 0),
            outline_item("[1,2]", Some(5), 1),
            outline_item("附录", None, 0),
        ];
        let other = vec![outline_item("另一文档", Some(1), 0)];
        upsert_document(&connection, &document).await.unwrap();
        assert_eq!(
            load_pdf_outline_override_tx(&connection, &key)
                .await
                .unwrap(),
            None
        );
        save_pdf_outline_override_tx(&connection, &key, Some(&original))
            .await
            .unwrap();
        save_pdf_outline_override_tx(&connection, other_key, Some(&other))
            .await
            .unwrap();

        document.last_page = 2;
        upsert_document(&connection, &document).await.unwrap();
        remove_recent_document_tx(&connection, &key).await.unwrap();
        drop(connection);

        let connection = open_database(&path).await.unwrap();
        assert_eq!(
            load_pdf_outline_override_tx(&connection, &key)
                .await
                .unwrap(),
            Some(original)
        );
        let updated = vec![outline_item("修订目录", Some(2), 0)];
        save_pdf_outline_override_tx(&connection, &key, Some(&updated))
            .await
            .unwrap();
        assert_eq!(
            load_pdf_outline_override_tx(&connection, &key)
                .await
                .unwrap(),
            Some(updated)
        );
        save_pdf_outline_override_tx(&connection, &key, Some(&[]))
            .await
            .unwrap();
        assert_eq!(
            load_pdf_outline_override_tx(&connection, &key)
                .await
                .unwrap(),
            Some(vec![])
        );
        save_pdf_outline_override_tx(&connection, &key, None)
            .await
            .unwrap();
        assert_eq!(
            load_pdf_outline_override_tx(&connection, &key)
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            load_pdf_outline_override_tx(&connection, other_key)
                .await
                .unwrap(),
            Some(other)
        );
    }

    #[tokio::test]
    async fn pdf_outline_override_rejects_invalid_inputs_and_keeps_previous_outline() {
        let connection = migrated_test_connection().await;
        let key = "desktop:/valid.pdf";
        let valid = vec![outline_item("有效目录", Some(2), 0)];
        save_pdf_outline_override_tx(&connection, key, Some(&valid))
            .await
            .unwrap();
        let invalid = [
            vec![outline_item("  ", Some(1), 0)],
            vec![outline_item("无效页码", Some(0), 0)],
            vec![outline_item("无效页码", Some(-1), 0)],
            vec![outline_item("无效页码", Some(i64::MAX), 0)],
            vec![outline_item("首项不是顶层", Some(1), 1)],
            vec![outline_item("顶层", None, 0), outline_item("跨级", None, 2)],
        ];
        for items in invalid {
            assert!(matches!(
                save_pdf_outline_override_tx(&connection, key, Some(&items)).await,
                Err(DbError::InvalidPdfOutline(_))
            ));
        }
        assert_eq!(
            load_pdf_outline_override_tx(&connection, key)
                .await
                .unwrap(),
            Some(valid.clone())
        );
        assert!(
            serde_json::from_value::<PersistedPdfOutlineItem>(serde_json::json!({
                "title": "非整数页码", "page": 1.5, "depth": 0
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<PersistedPdfOutlineItem>(serde_json::json!({
                "title": "负数层级", "page": 1, "depth": -1
            }))
            .is_err()
        );
        for key in ["paper:private", ""] {
            assert!(matches!(
                save_pdf_outline_override_tx(&connection, key, Some(&valid)).await,
                Err(DbError::InvalidPdfOutline(_))
            ));
            assert!(matches!(
                save_pdf_outline_override_tx(&connection, key, None).await,
                Err(DbError::InvalidPdfOutline(_))
            ));
            assert!(matches!(
                load_pdf_outline_override_tx(&connection, key).await,
                Err(DbError::InvalidPdfOutline(_))
            ));
        }
        let stored_rows: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM pdf_outline_overrides",
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(stored_rows, 1);
    }

    #[tokio::test]
    async fn upgrades_migration_008_to_fts_without_replaying_or_dropping_vectors() {
        let connection = open_memory().await;
        sql::script(
            &connection,
            "CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
        )
            .await
            .unwrap();
        for migration in &MIGRATIONS[..8] {
            apply_migration(&connection, migration).await.unwrap();
        }
        connection.exec(
            "INSERT INTO knowledge_vector_cache (paper_id, model_key, content_key, dimension, chunk_count, vectors)
             VALUES ('old-paper', 'old-model', 'old-chunks', 1, 1, ?1)",
            vec![rbs::Value::Binary(1.0f32.to_le_bytes().to_vec())], ).await.unwrap();

        apply_migrations(&connection).await.unwrap();
        apply_migrations(&connection).await.unwrap();
        let count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM schema_migrations",
            vec![],
        )
            .await
            .unwrap();
        let vectors: Vec<u8> = sql::scalar(
            &connection,
            "SELECT vectors FROM knowledge_vector_cache",
            vec![],
        )
            .await
            .unwrap();
        let secure: i64 = sql::scalar(
            &connection,
            "SELECT v FROM knowledge_chunks_fts_config WHERE k = 'secure-delete'",
            vec![],
        )
            .await
            .unwrap();
        assert_eq!(count, MIGRATIONS.len() as i64);
        assert_eq!(vectors, 1.0f32.to_le_bytes());
        assert!(sql::scalar::<bool>(
            &connection,
            "SELECT hnsw_graph IS NULL AND hnsw_digest IS NULL AND vector_revision=0 FROM knowledge_vector_cache",
            vec![],
        )
        .await
        .unwrap());
        assert_eq!(secure, 1);
        assert!(table_exists(&connection, "knowledge_chunks").await.unwrap());
        assert!(table_exists(&connection, "kg_hyperedges").await.unwrap());
        assert_eq!(
            sql::scalar::<String>(
                &connection,
                "SELECT typeof(vectors) FROM knowledge_vector_cache",
                vec![],
            )
            .await
            .unwrap(),
            "blob",
        );
    }

    #[tokio::test]
    async fn upgrades_legacy_database_without_migration_registry() {
        let connection = open_memory().await;
        for migration in &MIGRATIONS[..2] {
            sql::script(&connection, migration.sql).await.unwrap();
        }
        connection
            .exec(
                "INSERT INTO documents (document_key, display_name, last_opened_at, favorite)
             VALUES ('legacy-paper', 'Legacy paper', '2026-07-02T00:00:00Z', 1)",
                vec![],
            )
            .await
            .unwrap();

        apply_migrations(&connection).await.unwrap();
        apply_migrations(&connection).await.unwrap();

        let rows = sql::rows(
            &connection,
            "SELECT version FROM schema_migrations ORDER BY version ASC",
            vec![],
        )
            .await
            .unwrap();
        let versions = rows
            .iter()
            .map(|row| row.named::<String>("version"))
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            versions,
            MIGRATIONS
                .iter()
                .map(|migration| migration.version)
                .collect::<Vec<_>>()
        );
        let favorites = list_favorite_documents_tx(&connection).await.unwrap();
        assert_eq!(favorites[0].document_key, "legacy-paper");
        assert_eq!(favorites[0].display_name, "Legacy paper");
    }

    #[tokio::test]
    async fn failing_multi_statement_migration_leaves_no_partial_schema_or_version() {
        let connection = migrated_test_connection().await;
        let migration = Migration {
            version: "failed-test-migration",
            sql:
            "CREATE TABLE unfinished_table (id INTEGER); INSERT INTO missing_table VALUES (1);",
        };
        assert!(apply_migration(&connection, &migration).await.is_err());
        assert!(!table_exists(&connection, "unfinished_table").await.unwrap());
        let count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM schema_migrations WHERE version = ?1",
            sql_params![migration.version],
        )
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn opens_database_twice_without_replaying_alter_table() {
        let path = std::env::temp_dir().join(format!(
            "smartreader-test-{}-{}.sqlite3",
            std::process::id(),
            now_rfc3339().replace([':', '.'], "-")
        ));

        let connection = open_database(&path).await.expect("first open");
        drop(connection);
        let connection = open_database(&path).await.expect("second open");

        let table_count: i64 = sql::scalar(&connection, "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'", vec![]).await
            .expect("table count");

        assert_eq!(table_count, 1);
        drop(connection);
        std::fs::remove_file(path).ok();
    }

    #[tokio::test]
    async fn open_database_enables_foreign_keys() {
        let path = std::env::temp_dir().join(format!(
            "smartreader-fk-test-{}-{}.sqlite3",
            std::process::id(),
            now_rfc3339().replace([':', '.'], "-")
        ));

        let connection = open_database(&path).await.expect("open database");
        let enabled: i64 = sql::scalar(&connection, "PRAGMA foreign_keys", vec![])
            .await
            .expect("foreign key pragma");

        assert_eq!(enabled, 1);
        let mode: String = sql::scalar(&connection, "PRAGMA journal_mode", vec![])
            .await
            .expect("journal mode pragma");
        let timeout: i64 = sql::scalar(&connection, "PRAGMA busy_timeout", vec![])
            .await
            .expect("busy timeout pragma");
        let pool = connection.get_pool().unwrap().state().await;
        assert_eq!(mode, "wal");
        assert_eq!(timeout, 5000);
        assert_eq!(pool["max_open"].as_u64(), Some(1));
        drop(connection);
        std::fs::remove_file(path).ok();
    }

    #[tokio::test]
    async fn reads_json_shaped_document_and_annotation_text_verbatim() {
        let connection = migrated_test_connection().await;
        let document = test_document("desktop:/paper.pdf", "null");
        upsert_document(&connection, &document).await.unwrap();
        let document = get_document_tx(&connection, &document.document_key)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(document.display_name, "null");

        let annotation = PersistedAnnotation {
            id: None,
            document_key: document.document_key,
            page: 1,
            r#type: "note".to_owned(),
            color: "yellow".to_owned(),
            text: Some("{\"x\": 1, \"y\": 2}".to_owned()),
            quote: Some("[1, 2]".to_owned()),
            areas: serde_json::json!([{ "rect": [1, 2, 3, 4] }]),
            tag_ids: Some(vec![]),
            created_at: "2026-07-02T00:00:00Z".to_owned(),
            updated_at: "2026-07-02T00:00:00Z".to_owned(),
        };
        let annotation = upsert_annotation(&connection, annotation).await.unwrap();
        let listed = list_annotations_for_document(&connection, &annotation.document_key)
            .await
            .unwrap();
        assert_eq!(listed, vec![annotation]);
    }

    #[tokio::test]
    async fn saves_and_loads_reader_preferences() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let preferences = serde_json::json!({
            "theme": "sepia",
            "fontSize": 18,
            "showToolbar": true
        });

        save_preferences_tx(&connection, &preferences)
            .await
            .expect("save preferences");

        assert_eq!(
            load_preferences_tx(&connection)
                .await
                .expect("load preferences"),
            Some(preferences)
        );
    }

    #[tokio::test]
    async fn opens_database_and_creates_schema() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let table_count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'documents'",
            vec![],
        )
            .await
            .expect("table count");

        assert_eq!(table_count, 1);
    }

    #[tokio::test]
    async fn opens_reader_core_schema() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let tables = [
            "bookmarks",
            "annotations",
            "cache_entries",
            "preferences",
            "sessions",
            "session_tabs",
        ];

        for table in tables {
            let count: i64 = sql::scalar(
                &connection,
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                sql_params![table],
            )
                .await
                .expect("table count");
            assert_eq!(count, 1, "{table} table should exist");
        }

        let favorite_column_count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM pragma_table_info('documents') WHERE name = 'last_error'",
            vec![],
        )
            .await
            .expect("column count");
        assert_eq!(favorite_column_count, 1);
    }

    #[tokio::test]
    async fn opens_tag_activity_log_schema() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let table_count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'tag_activity_log'",
            vec![],
        )
            .await
            .expect("table count");
        let index_count: i64 = sql::scalar(&connection, "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_tag_activity_log_tag_id', 'idx_tag_activity_log_created_at', 'idx_tag_activity_log_action')", vec![]).await
            .expect("index count");

        assert_eq!(table_count, 1);
        assert_eq!(index_count, 3);
    }

    #[tokio::test]
    async fn records_tag_activity_for_tag_mutations() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "深度学习".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("create tag");
        let renamed = rename_tag_tx(&connection, tag.id, "机器学习")
            .await
            .expect("rename tag");
        delete_tag_tx(&connection, renamed.id)
            .await
            .expect("delete tag");

        let actions: Vec<String> = sql::rows(
            &connection,
            "SELECT CAST(action AS BLOB) AS action FROM tag_activity_log ORDER BY id ASC",
            vec![],
        )
            .await
            .expect("query actions")
            .iter()
            .map(|row| row.named("action"))
            .collect::<Result<Vec<_>, _>>()
            .expect("collect actions");

        assert_eq!(actions, vec!["create", "rename", "delete"]);
    }

    #[tokio::test]
    async fn loads_tag_dashboard_from_real_relations() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");
        upsert_document(
            &connection,
            &PersistedDocument {
                document_key: "desktop:/paper.pdf".to_string(),
                path: Some("/Users/mario/Papers/paper.pdf".to_string()),
                display_name: "Attention Is All You Need.pdf".to_string(),
                file_size: None,
                modified_at: None,
                page_count: Some(15),
                last_page: 1,
                progress: 0.2,
                missing: false,
                last_opened_at: None,
                tag_ids: Vec::new(),
            },
        )
            .await
            .expect("save document");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "Transformer".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("create tag");
        attach_document_tag_tx(&connection, "desktop:/paper.pdf", tag.id)
            .await
            .expect("attach tag");

        let dashboard = load_tag_dashboard_tx(&connection)
            .await
            .expect("load dashboard");

        assert_eq!(dashboard.overview.total_tags, 1);
        assert_eq!(dashboard.overview.active_tags, 1);
        assert_eq!(dashboard.overview.total_usage, 1);
        assert_eq!(dashboard.tags[0].name, "Transformer");
        assert_eq!(
            dashboard.details[0].documents[0].display_name,
            "Attention Is All You Need.pdf",
        );
        assert_eq!(dashboard.details[0].folder_distribution[0].count, 1);
        assert!(!dashboard.details[0].activities.is_empty());
    }

    #[tokio::test]
    async fn cache_stats_returns_empty_totals_without_cache_entries() {
        let connection = migrated_test_connection().await;

        let stats = load_cache_stats_tx(&connection).await.expect("cache stats");

        assert_eq!(
            stats,
            CacheStats {
                used_bytes: 0,
                total_bytes: DEFAULT_CACHE_TOTAL_BYTES,
                file_count: 0,
            }
        );
    }

    #[tokio::test]
    async fn cache_stats_sums_cache_entry_sizes_and_counts_files() {
        let connection = migrated_test_connection().await;
        connection
            .exec(
                r#"
                INSERT INTO cache_entries (
                    document_key, source_path, cache_path, file_size, modified_at, created_at,
                    last_used_at
                )
                VALUES
                    (?1, ?2, ?3, ?4, ?5, ?6, ?6),
                    (?7, ?8, ?9, ?10, ?11, ?6, ?6)
                "#,
                sql_params![
                    "desktop:/tmp/one.pdf",
                    "/tmp/one.pdf",
                    "/cache/one.pdf",
                    1024,
                    "2026-07-02T00:00:00Z",
                    "2026-07-02T00:01:00Z",
                    "desktop:/tmp/two.pdf",
                    "/tmp/two.pdf",
                    "/cache/two.pdf",
                    2048,
                    "2026-07-02T00:02:00Z",
                ],
            )
            .await
            .expect("insert cache entries");

        let stats = load_cache_stats_tx(&connection).await.expect("cache stats");

        assert_eq!(
            stats,
            CacheStats {
                used_bytes: 3072,
                total_bytes: DEFAULT_CACHE_TOTAL_BYTES,
                file_count: 2,
            }
        );
    }

    #[tokio::test]
    async fn upserts_and_lists_documents() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-15T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };

        upsert_document(&connection, &document)
            .await
            .expect("upsert");
        let documents = list_documents(&connection).await.expect("list");

        assert_eq!(documents.len(), 1);
        assert_eq!(documents[0].document_key, document.document_key);
        assert_eq!(documents[0].display_name, document.display_name);
        assert!(documents[0].last_opened_at.is_some());
        assert!(documents[0].tag_ids.is_empty());
    }

    #[tokio::test]
    async fn finds_existing_documents_even_when_hidden_from_recent_files() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");
        let mut document = test_document("desktop:/tmp/older.pdf", "older.pdf");
        document.last_page = 7;
        document.page_count = Some(20);
        upsert_document(&connection, &document)
            .await
            .expect("save older record");
        remove_recent_document_tx(&connection, &document.document_key)
            .await
            .expect("hide recent record");
        assert!(list_documents(&connection)
            .await
            .expect("recent list")
            .is_empty());
        let found = get_document_tx(&connection, &document.document_key)
            .await
            .expect("lookup")
            .expect("existing record");
        assert_eq!(found.document_key, document.document_key);
        assert_eq!(found.last_page, 7);
        assert_eq!(found.page_count, Some(20));
        assert!(get_document_tx(&connection, "desktop:/tmp/unknown.pdf")
            .await
            .expect("unknown lookup")
            .is_none());
    }

    fn test_document(key: &str, name: &str) -> PersistedDocument {
        PersistedDocument {
            document_key: key.to_string(),
            path: Some(format!("/tmp/{name}")),
            display_name: name.to_string(),
            file_size: Some(100),
            modified_at: Some("2026-07-08T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        }
    }

    #[tokio::test]
    async fn lists_recent_documents_with_last_opened_at_and_tag_ids() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let document = test_document("desktop:/tmp/tagged.pdf", "tagged.pdf");
        upsert_document(&connection, &document)
            .await
            .expect("upsert document");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "AI".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("create tag");
        attach_document_tag_tx(&connection, "desktop:/tmp/tagged.pdf", tag.id)
            .await
            .expect("attach document tag");

        let documents = list_documents(&connection).await.expect("list documents");

        assert_eq!(documents.len(), 1);
        assert_eq!(documents[0].document_key, "desktop:/tmp/tagged.pdf");
        assert!(documents[0].last_opened_at.is_some());
        assert_eq!(documents[0].tag_ids, vec![tag.id]);
    }

    #[tokio::test]
    async fn hides_single_recent_document_without_deleting_related_data() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        upsert_document(
            &connection,
            &test_document("desktop:/tmp/hidden.pdf", "hidden.pdf"),
        )
            .await
            .expect("upsert document");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "Research".to_string(),
                color: "#10b981".to_string(),
            },
        )
            .await
            .expect("create tag");
        attach_document_tag_tx(&connection, "desktop:/tmp/hidden.pdf", tag.id)
            .await
            .expect("attach document tag");

        remove_recent_document_tx(&connection, "desktop:/tmp/hidden.pdf")
            .await
            .expect("hide recent document");

        assert!(list_documents(&connection).await.expect("list").is_empty());
        assert_eq!(
            list_document_tag_ids_tx(&connection, "desktop:/tmp/hidden.pdf")
                .await
                .expect("tag ids"),
            vec![tag.id],
        );
    }

    #[tokio::test]
    async fn clear_recent_documents_hides_all_visible_recents_and_reopen_restores_one() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let first = test_document("desktop:/tmp/first.pdf", "first.pdf");
        let second = test_document("desktop:/tmp/second.pdf", "second.pdf");
        upsert_document(&connection, &first)
            .await
            .expect("upsert first");
        upsert_document(&connection, &second)
            .await
            .expect("upsert second");

        clear_recent_documents_tx(&connection)
            .await
            .expect("clear recents");

        assert!(list_documents(&connection)
            .await
            .expect("list hidden")
            .is_empty());

        upsert_document(&connection, &first)
            .await
            .expect("reopen first");
        let documents = list_documents(&connection).await.expect("list restored");

        assert_eq!(documents.len(), 1);
        assert_eq!(documents[0].document_key, "desktop:/tmp/first.pdf");
    }

    #[tokio::test]
    async fn saves_and_loads_reader_session() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");

        let session = PersistedReaderSession {
            active_document_key: Some(document.document_key.clone()),
            sidebar_open: true,
            tabs: vec![PersistedSessionTab {
                document_key: document.document_key.clone(),
                tab_order: 0,
                page: 4,
                zoom: 1.25,
                history: PersistedHistory {
                    current_page: 4,
                    back_stack: vec![1],
                    forward_stack: vec![],
                },
            }],
        };

        save_reader_session_tx(&connection, &session)
            .await
            .expect("save");
        assert_eq!(
            load_reader_session_tx(&connection).await.expect("load"),
            Some(session)
        );
    }

    #[tokio::test]
    async fn saving_empty_reader_session_clears_previous_tabs() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");

        let session = PersistedReaderSession {
            active_document_key: Some(document.document_key.clone()),
            sidebar_open: true,
            tabs: vec![PersistedSessionTab {
                document_key: document.document_key,
                tab_order: 0,
                page: 4,
                zoom: 1.25,
                history: PersistedHistory {
                    current_page: 4,
                    back_stack: vec![1],
                    forward_stack: vec![],
                },
            }],
        };
        save_reader_session_tx(&connection, &session)
            .await
            .expect("save session");

        let empty_session = PersistedReaderSession {
            active_document_key: None,
            sidebar_open: false,
            tabs: vec![],
        };
        save_reader_session_tx(&connection, &empty_session)
            .await
            .expect("save empty session");

        assert_eq!(
            load_reader_session_tx(&connection).await.expect("load"),
            Some(empty_session)
        );
    }

    #[tokio::test]
    async fn marks_and_lists_favorite_documents() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let first_document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 7,
            progress: 0.35,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        let second_document = PersistedDocument {
            document_key: "desktop:/tmp/newer.pdf".to_string(),
            path: Some("/tmp/newer.pdf".to_string()),
            display_name: "newer.pdf".to_string(),
            file_size: Some(200),
            modified_at: Some("2026-06-17T00:00:00Z".to_string()),
            page_count: Some(50),
            last_page: 50,
            progress: 1.0,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };

        upsert_document(&connection, &first_document)
            .await
            .expect("first document");
        upsert_document(&connection, &second_document)
            .await
            .expect("second document");
        connection
            .exec(
                "UPDATE documents SET last_opened_at = ?1 WHERE document_key = ?2",
                sql_params!["2026-07-01T00:00:00Z", &first_document.document_key],
            )
            .await
            .expect("set first open time");
        connection
            .exec(
                "UPDATE documents SET last_opened_at = ?1 WHERE document_key = ?2",
                sql_params!["2026-07-02T00:00:00Z", &second_document.document_key],
            )
            .await
            .expect("set second open time");
        set_document_favorite_tx(&connection, &first_document.document_key, true)
            .await
            .expect("favorite first");
        set_document_favorite_tx(&connection, &second_document.document_key, true)
            .await
            .expect("favorite second");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "机器学习".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("create tag");
        attach_document_tag_tx(&connection, &first_document.document_key, tag.id)
            .await
            .expect("attach tag");

        let favorites = list_favorite_documents_tx(&connection)
            .await
            .expect("favorites");

        assert_eq!(favorites.len(), 2);
        assert_eq!(favorites[0].document_key, second_document.document_key);
        assert_eq!(favorites[0].tag_ids, Vec::<i64>::new());
        assert_eq!(favorites[0].page_count, second_document.page_count);
        assert!(!favorites[0].missing);
        assert!(favorites[0].last_opened_at.is_some());
        assert_eq!(favorites[1].document_key, first_document.document_key);
        assert_eq!(favorites[1].tag_ids, vec![tag.id]);
        assert_eq!(favorites[1].page_count, first_document.page_count);
        assert_eq!(favorites[1].last_page, first_document.last_page);
        assert_eq!(favorites[1].progress, first_document.progress);
    }

    #[tokio::test]
    async fn favoriting_missing_document_key_fails() {
        let connection = migrated_test_connection().await;

        let result = set_document_favorite_tx(&connection, "desktop:/tmp/missing.pdf", true).await;

        assert!(matches!(result, Err(DbError::NotFound)));
    }

    #[tokio::test]
    async fn migrates_bookmark_note_and_accepts_legacy_payloads() {
        let connection = migrated_test_connection().await;

        let note_column_count: i64 = sql::scalar(
            &connection,
            "SELECT count(*) FROM pragma_table_info('bookmarks') WHERE name = 'note'",
            vec![],
        )
            .await
            .expect("bookmark note column");
        let legacy: PersistedBookmark = serde_json::from_value(serde_json::json!({
            "id": null,
            "documentKey": "desktop:/tmp/legacy.pdf",
            "page": 2,
            "title": "Legacy bookmark",
            "createdAt": "2026-07-20T00:00:00Z",
            "updatedAt": "2026-07-20T00:00:00Z"
        }))
            .expect("legacy payload without note");
        let saved_legacy = upsert_bookmark(&connection, legacy)
            .await
            .expect("save legacy payload without note");
        connection
            .exec(
                r#"
                INSERT INTO bookmarks (document_key, page, title, created_at, updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5)
                "#,
                sql_params![
                    "desktop:/tmp/historical.pdf",
                    4,
                    "Historical bookmark",
                    "2026-07-19T00:00:00Z",
                    "2026-07-19T00:00:00Z",
                ],
            )
            .await
            .expect("historical row without note");
        let historical_note: Option<String> = sql::scalar(
            &connection,
            "SELECT CAST(note AS BLOB) FROM bookmarks WHERE document_key = ?1",
            sql_params!["desktop:/tmp/historical.pdf"],
        )
            .await
            .expect("historical note");

        assert_eq!(note_column_count, 1);
        assert_eq!(saved_legacy.note, None);
        assert_eq!(historical_note, None);
    }

    #[tokio::test]
    async fn saves_loads_and_clears_bookmark_note() {
        let connection = migrated_test_connection().await;
        let saved = upsert_bookmark(
            &connection,
            PersistedBookmark {
                id: None,
                document_key: "desktop:/tmp/noted.pdf".to_string(),
                page: 8,
                title: "Core result".to_string(),
                note: Some("  Compare with section 3  ".to_string()),
                created_at: "2026-07-20T00:00:00Z".to_string(),
                updated_at: "2026-07-20T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("save noted bookmark");

        assert_eq!(saved.note.as_deref(), Some("Compare with section 3"));
        let loaded = list_bookmarks_for_document(&connection, "desktop:/tmp/noted.pdf")
            .await
            .expect("load noted bookmark");
        assert_eq!(loaded[0].note.as_deref(), Some("Compare with section 3"));

        let cleared = upsert_bookmark(
            &connection,
            PersistedBookmark {
                note: Some("   ".to_string()),
                updated_at: "2026-07-20T01:00:00Z".to_string(),
                ..saved
            },
        )
            .await
            .expect("clear bookmark note");
        let stored_note: Option<String> = sql::scalar(
            &connection,
            "SELECT CAST(note AS BLOB) FROM bookmarks WHERE id = ?1",
            sql_params![cleared.id.expect("persisted id")],
        )
            .await
            .expect("stored note");

        assert_eq!(cleared.note, None);
        assert_eq!(stored_note, None);
    }

    #[tokio::test]
    async fn lists_all_bookmarks_with_document_metadata() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-07-01T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 1,
            progress: 0.0,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        upsert_bookmark(
            &connection,
            PersistedBookmark {
                id: None,
                document_key: document.document_key.clone(),
                page: 12,
                title: "Important section".to_string(),
                note: Some("Read again".to_string()),
                created_at: "2026-07-01T00:00:00Z".to_string(),
                updated_at: "2026-07-01T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("bookmark");

        let records = list_all_bookmark_records_tx(&connection)
            .await
            .expect("records");

        assert_eq!(records.len(), 1);
        assert_eq!(records[0].document_key, document.document_key);
        assert_eq!(
            records[0].document_display_name.as_deref(),
            Some("book.pdf")
        );
        assert_eq!(records[0].document_path.as_deref(), Some("/tmp/book.pdf"));
        assert!(!records[0].document_missing);
        assert_eq!(records[0].title, "Important section");
        assert_eq!(records[0].note.as_deref(), Some("Read again"));
    }

    #[tokio::test]
    async fn loads_bookmark_dashboard_with_document_groups_and_orphans() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/dashboard.pdf".to_string(),
            path: Some("/tmp/dashboard.pdf".to_string()),
            display_name: "Dashboard.pdf".to_string(),
            file_size: Some(4096),
            modified_at: Some("2026-07-20T00:00:00Z".to_string()),
            page_count: Some(80),
            last_page: 1,
            progress: 0.0,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");

        for (page, title, note) in [
            (8, "Architecture", Some("Facade boundary".to_string())),
            (24, "Evaluation", None),
        ] {
            upsert_bookmark(
                &connection,
                PersistedBookmark {
                    id: None,
                    document_key: document.document_key.clone(),
                    page,
                    title: title.to_string(),
                    note,
                    created_at: format!("2026-07-20T00:{page:02}:00Z"),
                    updated_at: format!("2026-07-20T00:{page:02}:00Z"),
                },
            )
                .await
                .expect("document bookmark");
        }
        upsert_bookmark(
            &connection,
            PersistedBookmark {
                id: None,
                document_key: "desktop:/tmp/orphan.pdf".to_string(),
                page: 3,
                title: "Orphan".to_string(),
                note: None,
                created_at: "2026-07-20T01:00:00Z".to_string(),
                updated_at: "2026-07-20T01:00:00Z".to_string(),
            },
        )
            .await
            .expect("orphan bookmark");

        let dashboard = load_bookmark_dashboard_tx(&connection)
            .await
            .expect("bookmark dashboard");
        let document_group = dashboard
            .groups
            .iter()
            .find(|group| group.document.document_key == document.document_key)
            .expect("document group");
        let orphan_group = dashboard
            .groups
            .iter()
            .find(|group| group.document.document_key == "desktop:/tmp/orphan.pdf")
            .expect("orphan group");

        assert_eq!(dashboard.total_bookmarks, 3);
        assert_eq!(document_group.bookmark_count, 2);
        assert_eq!(document_group.document.display_name, "Dashboard.pdf");
        assert_eq!(document_group.document.file_size, Some(4096));
        assert_eq!(document_group.document.page_count, Some(80));
        assert_eq!(
            document_group.bookmarks[0].note.as_deref(),
            Some("Facade boundary")
        );
        assert!(orphan_group.document.missing);
        assert_eq!(
            orphan_group.document.display_name,
            "desktop:/tmp/orphan.pdf"
        );
        assert_eq!(orphan_group.document.path, None);
        assert_eq!(orphan_group.document.file_size, None);
        assert_eq!(orphan_group.document.page_count, None);
    }

    #[tokio::test]
    async fn lists_all_annotations_with_document_metadata_and_tag_ids() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/annotated.pdf".to_string(),
            path: Some("/tmp/annotated.pdf".to_string()),
            display_name: "annotated.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-07-01T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 1,
            progress: 0.0,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "Research".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("tag");
        let annotation = upsert_annotation(
            &connection,
            PersistedAnnotation {
                id: None,
                document_key: document.document_key.clone(),
                page: 3,
                r#type: "note".to_string(),
                color: "#facc15".to_string(),
                text: Some("Remember this claim".to_string()),
                quote: Some("quoted PDF text".to_string()),
                areas: serde_json::json!([]),
                tag_ids: Some(vec![tag.id]),
                created_at: "2026-07-01T00:00:00Z".to_string(),
                updated_at: "2026-07-01T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("annotation");

        let records = list_all_annotation_records_tx(&connection)
            .await
            .expect("records");

        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, annotation.id);
        assert_eq!(records[0].document_key, document.document_key);
        assert_eq!(
            records[0].document_display_name.as_deref(),
            Some("annotated.pdf")
        );
        assert_eq!(
            records[0].document_path.as_deref(),
            Some("/tmp/annotated.pdf")
        );
        assert_eq!(records[0].text.as_deref(), Some("Remember this claim"));
        assert_eq!(records[0].quote.as_deref(), Some("quoted PDF text"));
        assert_eq!(records[0].tag_ids, Some(vec![tag.id]));
    }

    #[tokio::test]
    async fn merges_tags_and_preserves_document_and_annotation_relations() {
        let connection = open_memory().await;
        apply_migrations(&connection).await.expect("schema applies");

        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        let annotation = upsert_annotation(
            &connection,
            PersistedAnnotation {
                id: None,
                document_key: document.document_key.clone(),
                page: 4,
                r#type: "highlight".to_string(),
                color: "#facc15".to_string(),
                text: Some("Important".to_string()),
                quote: Some("quoted text".to_string()),
                areas: serde_json::json!([]),
                tag_ids: Some(vec![]),
                created_at: "2026-06-16T00:00:00Z".to_string(),
                updated_at: "2026-06-16T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("annotation");

        let source = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "机器学习".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("source tag");
        let target = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "深度学习".to_string(),
                color: "#16a34a".to_string(),
            },
        )
            .await
            .expect("target tag");
        attach_document_tag_tx(&connection, &document.document_key, source.id)
            .await
            .expect("document tag");
        attach_annotation_tag_tx(
            &connection,
            annotation.id.expect("annotation id"),
            source.id,
        )
            .await
            .expect("annotation tag");

        let merged = merge_tags_tx(
            &connection,
            MergeTagsInput {
                source_tag_id: source.id,
                target_tag_id: target.id,
            },
        )
            .await
            .expect("merge");
        let tags = list_tags_tx(&connection).await.expect("tags");

        assert_eq!(merged.id, target.id);
        assert_eq!(merged.document_count, 1);
        assert_eq!(merged.annotation_count, 1);
        assert_eq!(tags, vec![merged]);
    }

    #[tokio::test]
    async fn list_annotations_returns_attached_tag_ids() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        let annotation = upsert_annotation(
            &connection,
            PersistedAnnotation {
                id: None,
                document_key: document.document_key.clone(),
                page: 4,
                r#type: "underline".to_string(),
                color: "#2563eb".to_string(),
                text: None,
                quote: Some("quoted text".to_string()),
                areas: serde_json::json!([]),
                tag_ids: Some(vec![]),
                created_at: "2026-06-16T00:00:00Z".to_string(),
                updated_at: "2026-06-16T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("annotation");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "重点".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("tag");

        attach_annotation_tag_tx(&connection, annotation.id.expect("annotation id"), tag.id)
            .await
            .expect("annotation tag");

        let annotations = list_annotations_for_document(&connection, &document.document_key)
            .await
            .expect("list");

        assert_eq!(annotations[0].tag_ids, Some(vec![tag.id]));
    }

    #[tokio::test]
    async fn save_annotation_replaces_tag_ids() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        let first = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "重点".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("first tag");
        let second = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "复习".to_string(),
                color: "#16a34a".to_string(),
            },
        )
            .await
            .expect("second tag");
        let annotation = upsert_annotation(
            &connection,
            PersistedAnnotation {
                id: None,
                document_key: document.document_key.clone(),
                page: 4,
                r#type: "note".to_string(),
                color: "#38bdf8".to_string(),
                text: Some("Original".to_string()),
                quote: None,
                areas: serde_json::json!([]),
                tag_ids: Some(vec![first.id]),
                created_at: "2026-06-16T00:00:00Z".to_string(),
                updated_at: "2026-06-16T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("annotation");

        let replaced = upsert_annotation(
            &connection,
            PersistedAnnotation {
                tag_ids: Some(vec![second.id]),
                text: Some("Changed".to_string()),
                ..annotation.clone()
            },
        )
            .await
            .expect("replace tags");

        assert_eq!(replaced.tag_ids, Some(vec![second.id]));

        let removed = upsert_annotation(
            &connection,
            PersistedAnnotation {
                tag_ids: Some(vec![]),
                ..replaced
            },
        )
            .await
            .expect("remove tags");

        assert_eq!(removed.tag_ids, Some(Vec::<i64>::new()));
        assert_eq!(
            list_annotations_for_document(&connection, &document.document_key)
                .await
                .expect("list")[0]
                .tag_ids,
            Some(Vec::<i64>::new())
        );
    }

    #[tokio::test]
    async fn save_annotation_rolls_back_when_replacing_with_invalid_tag_id() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "重点".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("tag");
        let annotation = upsert_annotation(
            &connection,
            PersistedAnnotation {
                id: None,
                document_key: document.document_key.clone(),
                page: 4,
                r#type: "note".to_string(),
                color: "#38bdf8".to_string(),
                text: Some("Original".to_string()),
                quote: None,
                areas: serde_json::json!([]),
                tag_ids: Some(vec![tag.id]),
                created_at: "2026-06-16T00:00:00Z".to_string(),
                updated_at: "2026-06-16T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("annotation");

        let result = upsert_annotation(
            &connection,
            PersistedAnnotation {
                text: Some("Changed".to_string()),
                tag_ids: Some(vec![404]),
                ..annotation
            },
        )
            .await;

        assert!(matches!(result, Err(DbError::NotFound)));

        let annotations = list_annotations_for_document(&connection, &document.document_key)
            .await
            .expect("list");

        assert_eq!(annotations[0].text, Some("Original".to_string()));
        assert_eq!(annotations[0].tag_ids, Some(vec![tag.id]));
    }

    #[tokio::test]
    async fn attach_document_tag_rejects_missing_document_without_inflating_counts() {
        let connection = migrated_test_connection().await;
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "机器学习".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("tag");

        let result = attach_document_tag_tx(&connection, "desktop:/tmp/missing.pdf", tag.id).await;

        assert!(matches!(result, Err(DbError::NotFound)));
        assert_eq!(
            tag_by_id(&connection, tag.id)
                .await
                .expect("tag")
                .document_count,
            0
        );
    }

    #[tokio::test]
    async fn attach_annotation_tag_rejects_missing_annotation_without_inflating_counts() {
        let connection = migrated_test_connection().await;
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "机器学习".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("tag");

        let result = attach_annotation_tag_tx(&connection, 404, tag.id).await;

        assert!(matches!(result, Err(DbError::NotFound)));
        assert_eq!(
            tag_by_id(&connection, tag.id)
                .await
                .expect("tag")
                .annotation_count,
            0
        );
    }

    #[tokio::test]
    async fn deleting_tagged_annotation_cascades_annotation_tag_relation() {
        let connection = migrated_test_connection().await;
        let document = PersistedDocument {
            document_key: "desktop:/tmp/book.pdf".to_string(),
            path: Some("/tmp/book.pdf".to_string()),
            display_name: "book.pdf".to_string(),
            file_size: Some(100),
            modified_at: Some("2026-06-16T00:00:00Z".to_string()),
            page_count: Some(20),
            last_page: 4,
            progress: 0.2,
            missing: false,
            last_opened_at: None,
            tag_ids: Vec::new(),
        };
        upsert_document(&connection, &document)
            .await
            .expect("document");
        let annotation = upsert_annotation(
            &connection,
            PersistedAnnotation {
                id: None,
                document_key: document.document_key,
                page: 4,
                r#type: "highlight".to_string(),
                color: "#facc15".to_string(),
                text: Some("Important".to_string()),
                quote: Some("quoted text".to_string()),
                areas: serde_json::json!([]),
                tag_ids: Some(vec![]),
                created_at: "2026-06-16T00:00:00Z".to_string(),
                updated_at: "2026-06-16T00:00:00Z".to_string(),
            },
        )
            .await
            .expect("annotation");
        let annotation_id = annotation.id.expect("annotation id");
        let tag = create_tag_tx(
            &connection,
            CreateTagInput {
                name: "机器学习".to_string(),
                color: "#2563eb".to_string(),
            },
        )
            .await
            .expect("tag");
        attach_annotation_tag_tx(&connection, annotation_id, tag.id)
            .await
            .expect("annotation tag");

        assert_eq!(
            tag_by_id(&connection, tag.id)
                .await
                .expect("tag")
                .annotation_count,
            1
        );

        connection
            .exec(
                "DELETE FROM annotations WHERE id = ?1",
                sql_params![annotation_id],
            )
            .await
            .expect("delete annotation");

        assert_eq!(
            tag_by_id(&connection, tag.id)
                .await
                .expect("tag")
                .annotation_count,
            0
        );
    }
}

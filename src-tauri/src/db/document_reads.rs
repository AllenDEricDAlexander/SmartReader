//! Document list queries project ordered tags in a single SQLite statement.

use super::{
    read_models, sql, tag_reads, DbError, FavoriteDocument, PersistedDocument, DOCUMENT_COLUMNS,
};
use rbatis::Executor;

pub(super) async fn recent(connection: &dyn Executor) -> Result<Vec<PersistedDocument>, DbError> {
    let query = format!(
        "SELECT {DOCUMENT_COLUMNS}, {} FROM documents
         WHERE recent_hidden_at IS NULL ORDER BY documents.last_opened_at DESC",
        tag_reads::DOCUMENT_IDS
    );
    sql::rows(connection, &query, vec![])
        .await?
        .iter()
        .map(|row| read_models::document(row, tag_reads::projected_ids(row)?))
        .collect()
}

pub(super) async fn favorites(connection: &dyn Executor) -> Result<Vec<FavoriteDocument>, DbError> {
    let query = format!(
        "SELECT CAST(document_key AS BLOB) AS document_key,
                CAST(display_name AS BLOB) AS display_name,
                CAST(path AS BLOB) AS path, last_page, progress, page_count, missing,
                CAST(last_opened_at AS BLOB) AS last_opened_at, {}
         FROM documents WHERE favorite = 1 ORDER BY documents.last_opened_at DESC",
        tag_reads::DOCUMENT_IDS
    );
    sql::rows(connection, &query, vec![])
        .await?
        .iter()
        .map(|row| read_models::favorite(row, tag_reads::projected_ids(row)?))
        .collect()
}

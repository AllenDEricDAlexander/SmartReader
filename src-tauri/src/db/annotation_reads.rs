//! Annotation lists retain their existing ordering and orphan-document behavior.

use super::{
    read_models, sql, sql_params, tag_reads, DbError, PersistedAnnotation,
    PersistedAnnotationRecord,
};
use rbatis::Executor;

pub(super) async fn for_document(
    connection: &dyn Executor,
    document_key: &str,
) -> Result<Vec<PersistedAnnotation>, DbError> {
    let query = format!(
        "SELECT a.id, CAST(a.document_key AS BLOB) AS document_key, a.page,
                CAST(a.type AS BLOB) AS type, CAST(a.color AS BLOB) AS color,
                CAST(a.text AS BLOB) AS text, CAST(a.quote AS BLOB) AS quote,
                CAST(a.areas_json AS BLOB) AS areas_json,
                CAST(a.created_at AS BLOB) AS created_at,
                CAST(a.updated_at AS BLOB) AS updated_at, {}
         FROM annotations a WHERE a.document_key = ?1
         ORDER BY a.page ASC, a.created_at ASC",
        tag_reads::ANNOTATION_IDS
    );
    sql::rows(connection, &query, sql_params![document_key])
        .await?
        .iter()
        .map(|row| read_models::annotation(row, 7, tag_reads::projected_ids(row)?))
        .collect()
}

pub(super) async fn all(
    connection: &dyn Executor,
) -> Result<Vec<PersistedAnnotationRecord>, DbError> {
    let query = format!(
        "SELECT a.id, CAST(a.document_key AS BLOB) AS document_key,
                CAST(d.display_name AS BLOB) AS display_name, CAST(d.path AS BLOB) AS path,
                COALESCE(d.missing, 1) AS missing, a.page, CAST(a.type AS BLOB) AS type,
                CAST(a.color AS BLOB) AS color, CAST(a.text AS BLOB) AS text,
                CAST(a.quote AS BLOB) AS quote, CAST(a.areas_json AS BLOB) AS areas_json,
                CAST(a.created_at AS BLOB) AS created_at,
                CAST(a.updated_at AS BLOB) AS updated_at, {}
         FROM annotations a LEFT JOIN documents d ON d.document_key = a.document_key
         ORDER BY COALESCE(d.display_name, a.document_key) COLLATE NOCASE ASC,
                  a.page ASC, a.created_at ASC",
        tag_reads::ANNOTATION_IDS
    );
    sql::rows(connection, &query, vec![])
        .await?
        .iter()
        .map(|row| read_models::annotation_record(row, tag_reads::projected_ids(row)?))
        .collect()
}

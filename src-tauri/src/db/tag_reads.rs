//! Ordered tag projections stay inside the parent SELECT and its read snapshot.
//! The outer row is never multiplied, and no variable-length IN list is needed.

use super::{sql, DbError};

pub(super) const DOCUMENT_IDS: &str = "
    CAST((SELECT json_group_array(tag_id) FROM (
        SELECT tag_id FROM document_tags
        WHERE document_key = documents.document_key ORDER BY tag_id ASC
    )) AS BLOB) AS tag_ids_json";

pub(super) const ANNOTATION_IDS: &str = "
    CAST((SELECT json_group_array(tag_id) FROM (
        SELECT tag_id FROM annotation_tags
        WHERE annotation_id = a.id ORDER BY tag_id ASC
    )) AS BLOB) AS tag_ids_json";

pub(super) fn projected_ids(row: &sql::Row) -> Result<Vec<i64>, DbError> {
    // BLOB preserves the JSON spelling across the driver's automatic TEXT decoding.
    Ok(serde_json::from_str(&row.named::<String>("tag_ids_json")?)?)
}

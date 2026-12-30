//! Pure decoders shared by the list read repositories and single-document reads.

use super::{
    decode_json_text, sql, DbError, FavoriteDocument, PersistedAnnotation,
    PersistedAnnotationRecord, PersistedDocument,
};

pub(super) fn document(row: &sql::Row, tag_ids: Vec<i64>) -> Result<PersistedDocument, DbError> {
    Ok(PersistedDocument {
        document_key: row.named("document_key")?,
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

pub(super) fn favorite(row: &sql::Row, tag_ids: Vec<i64>) -> Result<FavoriteDocument, DbError> {
    Ok(FavoriteDocument {
        document_key: row.named("document_key")?,
        display_name: row.named("display_name")?,
        path: row.named("path")?,
        last_page: row.named("last_page")?,
        progress: row.named("progress")?,
        page_count: row.named("page_count")?,
        missing: row.named::<i64>("missing")? == 1,
        last_opened_at: row.named("last_opened_at")?,
        tag_ids,
    })
}

pub(super) fn annotation(
    row: &sql::Row,
    json_column: usize,
    tag_ids: Vec<i64>,
) -> Result<PersistedAnnotation, DbError> {
    Ok(PersistedAnnotation {
        id: Some(row.named("id")?),
        document_key: row.named("document_key")?,
        page: row.named("page")?,
        r#type: row.named("type")?,
        color: row.named("color")?,
        text: row.named("text")?,
        quote: row.named("quote")?,
        areas: decode_json_text(&row.named::<String>("areas_json")?, json_column)?,
        tag_ids: Some(tag_ids),
        created_at: row.named("created_at")?,
        updated_at: row.named("updated_at")?,
    })
}

pub(super) fn annotation_record(
    row: &sql::Row,
    tag_ids: Vec<i64>,
) -> Result<PersistedAnnotationRecord, DbError> {
    let annotation = annotation(row, 10, tag_ids)?;
    Ok(PersistedAnnotationRecord {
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
    })
}

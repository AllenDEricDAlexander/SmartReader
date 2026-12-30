//! Real SQLite checks, including statement counts at the actual Executor boundary.

use super::*;
use rbatis::executor::RBatisRef;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

type SqlFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, rbatis::Error>> + Send + 'a>>;

struct MeasuredDatabase {
    rb: RBatis,
    queries: AtomicUsize,
    writes: AtomicUsize,
}

impl RBatisRef for MeasuredDatabase {
    fn rb_ref(&self) -> &RBatis {
        &self.rb
    }
}

impl Executor for MeasuredDatabase {
    fn id(&self) -> i64 {
        self.rb.id()
    }

    fn exec(
        &self,
        query: &str,
        args: Vec<rbs::Value>,
    ) -> SqlFuture<'_, rbatis::rbdc::db::ExecResult> {
        self.writes.fetch_add(1, Ordering::SeqCst);
        let query = query.to_owned();
        Box::pin(async move { self.rb.exec(&query, args).await })
    }

    fn query(&self, query: &str, args: Vec<rbs::Value>) -> SqlFuture<'_, rbs::Value> {
        self.queries.fetch_add(1, Ordering::SeqCst);
        let query = query.to_owned();
        Box::pin(async move { self.rb.query(&query, args).await })
    }
}

impl MeasuredDatabase {
    async fn new() -> Self {
        let rb = open_memory().await;
        apply_migrations(&rb).await.unwrap();
        Self {
            rb,
            queries: AtomicUsize::new(0),
            writes: AtomicUsize::new(0),
        }
    }

    fn reset(&self) {
        self.queries.store(0, Ordering::SeqCst);
        self.writes.store(0, Ordering::SeqCst);
    }

    fn assert_queries(&self, expected: usize) {
        assert_eq!(self.queries.load(Ordering::SeqCst), expected);
        assert_eq!(self.writes.load(Ordering::SeqCst), 0);
    }
}

async fn seed_tags(db: &MeasuredDatabase) {
    sql::script(
        db,
        "INSERT INTO tags (id, name, color, created_at, updated_at) VALUES
         (30, 'thirty', 'blue', 'created', 'updated'),
         (2, 'two', 'blue', 'created', 'updated'),
         (11, 'eleven', 'blue', 'created', 'updated');",
    )
    .await
    .unwrap();
}

async fn seed_documents(db: &MeasuredDatabase) {
    seed_tags(db).await;
    sql::script(
        db,
        r#"INSERT INTO documents
           (document_key, path, display_name, file_size, modified_at, page_count,
            last_opened_at, last_page, progress, missing, favorite, recent_hidden_at)
           VALUES
           ('null', '[1, 2]', '{"title":1}', NULL, 'null', NULL, '2026-12-03', 4, 0.2, 1, 1, NULL),
           ('[1,2]', NULL, 'false', 7, NULL, 9, '2026-12-02', 2, 0.5, 0, 1, 'hidden'),
           ('untagged', NULL, 'alpha', NULL, NULL, NULL, '2026-12-01', 1, 0, 0, 0, NULL);
           INSERT INTO document_tags VALUES
           ('null', 30, 'created'), ('null', 2, 'created'), ('null', 11, 'created'),
           ('[1,2]', 11, 'created'), ('orphan-relation', 30, 'created');"#,
    )
    .await
    .unwrap();
}

async fn seed_annotations(db: &MeasuredDatabase) {
    sql::script(
        db,
        r#"INSERT INTO annotations
           (id, document_key, page, type, color, text, quote, areas_json, created_at, updated_at)
           VALUES
           (1, 'null', 2, 'null', '[1,2]', 'null', '[1,2]', '{"region":[1,2]}', '03', 'updated'),
           (9, 'null', 1, 'note', 'blue', 'false', NULL, 'null', '02', 'updated'),
           (4, 'null', 1, 'note', 'blue', NULL, NULL, '[]', '01', 'updated'),
           (12, '[1,2]', 2, 'note', 'blue', NULL, NULL, '[]', '01', 'updated'),
           (7, 'aaa-orphan', 3, 'note', 'blue', NULL, NULL, '[]', '01', 'updated');
           INSERT INTO annotation_tags VALUES
           (9, 30, 'created'), (9, 2, 'created'), (9, 11, 'created'), (1, 11, 'created');"#,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn all_four_list_reads_use_one_statement_for_empty_results() {
    let db = MeasuredDatabase::new().await;
    db.reset();
    assert!(list_documents(&db).await.unwrap().is_empty());
    db.assert_queries(1);
    db.reset();
    assert!(list_favorite_documents_tx(&db).await.unwrap().is_empty());
    db.assert_queries(1);
    db.reset();
    assert!(list_annotations_for_document(&db, "missing' OR 1=1 --")
        .await
        .unwrap()
        .is_empty());
    db.assert_queries(1);
    db.reset();
    assert!(list_all_annotation_records_tx(&db)
        .await
        .unwrap()
        .is_empty());
    db.assert_queries(1);
}

#[tokio::test]
async fn document_reads_keep_hidden_favorites_order_lossless_text_nulls_and_sorted_tags() {
    let db = MeasuredDatabase::new().await;
    seed_documents(&db).await;
    db.reset();
    let recent = list_documents(&db).await.unwrap();
    db.assert_queries(1);
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0].document_key, "null");
    assert_eq!(recent[0].display_name, "{\"title\":1}");
    assert_eq!(recent[0].path.as_deref(), Some("[1, 2]"));
    assert_eq!(recent[0].modified_at.as_deref(), Some("null"));
    assert_eq!(recent[0].file_size, None);
    assert_eq!(recent[0].page_count, None);
    assert_eq!(recent[0].last_page, 4);
    assert_eq!(recent[0].progress, 0.2);
    assert!(recent[0].missing);
    assert_eq!(recent[0].tag_ids, vec![2, 11, 30]);
    assert_eq!(recent[1].document_key, "untagged");
    assert_eq!(recent[1].path, None);
    assert_eq!(recent[1].modified_at, None);
    assert!(recent[1].tag_ids.is_empty());
    assert_eq!(
        get_document_tx(&db, "null").await.unwrap().as_ref(),
        Some(&recent[0])
    );

    db.reset();
    let favorites = list_favorite_documents_tx(&db).await.unwrap();
    db.assert_queries(1);
    assert_eq!(favorites.len(), 2);
    assert_eq!(favorites[0].document_key, "null");
    assert_eq!(favorites[0].tag_ids, vec![2, 11, 30]);
    assert_eq!(favorites[1].document_key, "[1,2]");
    assert_eq!(favorites[1].display_name, "false");
    assert_eq!(favorites[1].path, None);
    assert_eq!(favorites[1].tag_ids, vec![11]);
    assert!(!favorites[1].missing);
}

#[tokio::test]
async fn annotation_reads_keep_orphans_hidden_documents_order_nulls_and_sorted_tags() {
    let db = MeasuredDatabase::new().await;
    seed_documents(&db).await;
    seed_annotations(&db).await;
    db.reset();
    let annotations = list_annotations_for_document(&db, "null").await.unwrap();
    db.assert_queries(1);
    assert_eq!(
        annotations
            .iter()
            .map(|row| row.id.unwrap())
            .collect::<Vec<_>>(),
        vec![4, 9, 1]
    );
    assert_eq!(annotations[0].tag_ids, Some(vec![]));
    assert_eq!(annotations[0].text, None);
    assert_eq!(annotations[0].quote, None);
    assert_eq!(annotations[1].tag_ids, Some(vec![2, 11, 30]));
    assert_eq!(annotations[1].text.as_deref(), Some("false"));
    assert_eq!(annotations[1].areas, serde_json::Value::Null);
    assert_eq!(annotations[2].r#type, "null");
    assert_eq!(annotations[2].color, "[1,2]");
    assert_eq!(annotations[2].text.as_deref(), Some("null"));
    assert_eq!(annotations[2].quote.as_deref(), Some("[1,2]"));
    assert_eq!(annotations[2].areas, serde_json::json!({"region": [1, 2]}));

    db.reset();
    let all = list_all_annotation_records_tx(&db).await.unwrap();
    db.assert_queries(1);
    assert_eq!(
        all.iter().map(|row| row.id.unwrap()).collect::<Vec<_>>(),
        vec![7, 12, 4, 9, 1]
    );
    assert_eq!(all[0].document_display_name, None);
    assert_eq!(all[0].document_path, None);
    assert!(all[0].document_missing);
    assert_eq!(all[0].tag_ids, Some(vec![]));
    assert_eq!(all[1].document_display_name.as_deref(), Some("false"));
    assert!(!all[1].document_missing);
    assert_eq!(
        all[2].document_display_name.as_deref(),
        Some("{\"title\":1}")
    );
    assert!(all[2].document_missing);
    assert_eq!(all[3].tag_ids, Some(vec![2, 11, 30]));

    db.reset();
    assert!(list_annotations_for_document(&db, "null' OR 1=1 --")
        .await
        .unwrap()
        .is_empty());
    db.assert_queries(1);
}

// The former N+1 reads are retained only here as a measured compatibility oracle.
async fn reference_recent(db: &dyn Executor) -> Vec<PersistedDocument> {
    let rows = sql::rows(
        db,
        &format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE recent_hidden_at IS NULL ORDER BY documents.last_opened_at DESC"),
        vec![],
    )
    .await
    .unwrap();
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        result.push(decode_document(db, &row).await.unwrap());
    }
    result
}

async fn reference_favorites(db: &dyn Executor) -> Vec<FavoriteDocument> {
    let rows = sql::rows(
        db,
        "SELECT CAST(document_key AS BLOB) AS document_key,
                CAST(display_name AS BLOB) AS display_name, CAST(path AS BLOB) AS path,
                last_page, progress, page_count, missing,
                CAST(last_opened_at AS BLOB) AS last_opened_at
         FROM documents WHERE favorite = 1 ORDER BY documents.last_opened_at DESC",
        vec![],
    )
    .await
    .unwrap();
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let tags = list_document_tag_ids_tx(db, &row.named::<String>("document_key").unwrap())
            .await
            .unwrap();
        result.push(read_models::favorite(&row, tags).unwrap());
    }
    result
}

const REFERENCE_ANNOTATION_COLUMNS: &str = "
    a.id, CAST(a.document_key AS BLOB) AS document_key,
    CAST(d.display_name AS BLOB) AS display_name, CAST(d.path AS BLOB) AS path,
    COALESCE(d.missing, 1) AS missing, a.page, CAST(a.type AS BLOB) AS type,
    CAST(a.color AS BLOB) AS color, CAST(a.text AS BLOB) AS text,
    CAST(a.quote AS BLOB) AS quote, CAST(a.areas_json AS BLOB) AS areas_json,
    CAST(a.created_at AS BLOB) AS created_at, CAST(a.updated_at AS BLOB) AS updated_at";

async fn reference_document_annotations(db: &dyn Executor, key: &str) -> Vec<PersistedAnnotation> {
    let rows = sql::rows(
        db,
        &format!(
            "SELECT {REFERENCE_ANNOTATION_COLUMNS} FROM annotations a
                  LEFT JOIN documents d ON d.document_key = a.document_key
                  WHERE a.document_key = ?1 ORDER BY a.page ASC, a.created_at ASC"
        ),
        sql_params![key],
    )
    .await
    .unwrap();
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let tags = list_annotation_tag_ids_tx(db, row.named("id").unwrap())
            .await
            .unwrap();
        result.push(read_models::annotation(&row, 7, tags).unwrap());
    }
    result
}

async fn reference_all_annotations(db: &dyn Executor) -> Vec<PersistedAnnotationRecord> {
    let rows = sql::rows(
        db,
        &format!(
            "SELECT {REFERENCE_ANNOTATION_COLUMNS} FROM annotations a
                  LEFT JOIN documents d ON d.document_key = a.document_key
                  ORDER BY COALESCE(d.display_name, a.document_key) COLLATE NOCASE ASC,
                           a.page ASC, a.created_at ASC"
        ),
        vec![],
    )
    .await
    .unwrap();
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let tags = list_annotation_tag_ids_tx(db, row.named("id").unwrap())
            .await
            .unwrap();
        result.push(read_models::annotation_record(&row, tags).unwrap());
    }
    result
}

#[tokio::test]
async fn all_four_reads_use_one_statement_beyond_999_rows_and_match_n_plus_one_reference() {
    const COUNT: usize = 1205;
    let db = MeasuredDatabase::new().await;
    seed_tags(&db).await;
    db.exec(
        "WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < ?1)
         INSERT INTO documents (document_key, display_name, last_opened_at, favorite)
         SELECT printf('doc-%04d', value), printf('Document %04d', value), printf('%08d', value), 1 FROM n",
        sql_params![COUNT],
    )
    .await
    .unwrap();
    db.exec(
        "WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < ?1)
         INSERT INTO annotations (id, document_key, page, type, color, text, quote, areas_json, created_at, updated_at)
         SELECT value, 'doc-0001', value % 7 + 1, 'note', 'blue',
                CASE WHEN value % 2 = 0 THEN 'null' ELSE NULL END,
                '[1,2]', '[]', printf('%08d', value), 'updated' FROM n",
        sql_params![COUNT],
    )
    .await
    .unwrap();
    sql::script(
        &db,
        "INSERT INTO document_tags SELECT document_key, tags.id, 'created' FROM documents CROSS JOIN tags WHERE documents.id % 2 = 0;
         INSERT INTO annotation_tags SELECT annotations.id, tags.id, 'created' FROM annotations CROSS JOIN tags WHERE annotations.id % 2 = 0;",
    )
    .await
    .unwrap();

    macro_rules! compare {
        ($name:literal, $projected:expr, $reference:expr) => {{
            db.reset();
            let start = Instant::now();
            let projected = $projected.await.unwrap();
            let projected_micros = start.elapsed().as_micros();
            assert_eq!(projected.len(), COUNT);
            db.assert_queries(1);
            db.reset();
            let start = Instant::now();
            let reference = $reference.await;
            let reference_micros = start.elapsed().as_micros();
            db.assert_queries(COUNT + 1);
            assert_eq!(projected, reference);
            println!(
                "{} rows={} projected_statements=1 reference_statements={} projected_us={} reference_us={}",
                $name, COUNT, COUNT + 1, projected_micros, reference_micros
            );
        }};
    }
    compare!("recent", list_documents(&db), reference_recent(&db));
    compare!(
        "favorites",
        list_favorite_documents_tx(&db),
        reference_favorites(&db)
    );
    compare!(
        "document_annotations",
        list_annotations_for_document(&db, "doc-0001"),
        reference_document_annotations(&db, "doc-0001")
    );
    compare!(
        "all_annotations",
        list_all_annotation_records_tx(&db),
        reference_all_annotations(&db)
    );
}

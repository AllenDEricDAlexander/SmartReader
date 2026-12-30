use super::*;
use crate::sql_params;
use serde_json::json;
use tempfile::tempdir;

#[tokio::test]
async fn database_and_backup_share_sqlite_with_wal_fixes() {
    // Catch accidental reversion to the 3.51.1 bundled build without relying
    // on two connections hitting the open/close deadlock during a test run.
    let rb = db::open_memory().await;
    let version = sql::scalar::<String>(&rb, "SELECT sqlite_version()", vec![])
        .await
        .unwrap();
    assert_eq!(version, rusqlite::version());
    assert!(rusqlite::version_number() >= 3_051_003, "SQLite {version}");
}

async fn seed(state: &DatabaseState, original: &Path) {
    let active = state.active.read().await;
    let rb = &active.rb;
    db::save_preferences_tx(rb, &json!({"theme":"eye-care"}))
        .await
        .unwrap();
    sql::script(rb, "INSERT INTO research_library_files VALUES('paper', X'0025FF');
        UPDATE research_library_state SET revision=11, data_json='{\"papers\":[]}' WHERE id=1;
        INSERT INTO knowledge_chunks(rowid,paper_id,chunk_id,page,title,content_key,child_text,parent_text)
        VALUES(77,'paper','part',1,'index','key','semantic search','context');").await.unwrap();
    fs::write(original, b"original").unwrap();
    let dir = active.directory.join("cache");
    fs::create_dir(&dir).unwrap();
    let pdf = dir.join("old.pdf");
    fs::write(&pdf, b"cached").unwrap();
    rb.exec("INSERT INTO cache_entries(document_key,source_path,cache_path,file_size,created_at,last_used_at)
           VALUES ('paper',?1,?2,6,'now','now')",sql_params![original.to_str().unwrap(),pdf.to_str().unwrap()]).await.unwrap();
}

async fn assert_data(state: &DatabaseState, original: &Path, revision: i64) {
    let current = state.active.read().await;
    let rb = &current.rb;
    assert_eq!(
        db::load_preferences_tx(rb).await.unwrap(),
        Some(json!({"theme":"eye-care"}))
    );
    assert_eq!(
        sql::scalar::<Vec<u8>>(rb, "SELECT bytes FROM research_library_files", vec![])
            .await
            .unwrap(),
        [0, 37, 255]
    );
    assert_eq!(
        sql::scalar::<i64>(rb, "SELECT revision FROM research_library_state", vec![])
            .await
            .unwrap(),
        revision
    );
    assert_eq!(
        sql::scalar::<i64>(
            rb,
            "SELECT rowid FROM knowledge_chunks_fts WHERE knowledge_chunks_fts MATCH 'semantic'",
            vec![]
        )
        .await
        .unwrap(),
        77
    );
    let row = sql::one(
        rb,
        "SELECT source_path,cache_path FROM cache_entries",
        vec![],
    )
    .await
    .unwrap();
    assert_eq!(PathBuf::from(row.get::<String>(0).unwrap()), original);
    assert_eq!(fs::read(original).unwrap(), b"original");
    let cache = PathBuf::from(row.get::<String>(1).unwrap());
    assert!(cache.starts_with(&current.directory));
    assert_eq!(fs::read(cache).unwrap(), b"cached");
}

#[tokio::test]
async fn hot_switch_keeps_wal_blobs_fts_and_cache_across_reopen_and_restore() {
    let root = tempdir().unwrap();
    let default = root.path().join("default");
    let other = root.path().join("文献 ' test");
    fs::create_dir(&other).unwrap();
    let original = root.path().join("original.pdf");
    let state = DatabaseState::open(default.clone()).await.unwrap();
    seed(&state, &original).await;
    assert!(
        fs::metadata(default.join("smartreader.sqlite3-wal"))
            .unwrap()
            .len()
            > 0
    );
    let location = state.relocate(other.clone()).await.unwrap();
    assert_eq!((location.file_count, location.cache_bytes), (1, 6));
    assert!(location.database_bytes > 0 && !location.is_default);
    #[cfg(unix)]
    assert!(!location.cleanup_pending);
    assert!(!default.join("smartreader.sqlite3").exists());
    assert_data(&state, &original, 11).await;
    state
        .active
        .read()
        .await
        .rb
        .exec("UPDATE research_library_state SET revision=12", vec![])
        .await
        .unwrap();
    drop(state);
    let state = DatabaseState::open(default.clone()).await.unwrap();
    assert_data(&state, &original, 12).await;
    assert!(state.relocate(default.clone()).await.unwrap().is_default);
    drop(state);
    let reopened = DatabaseState::open(default).await.unwrap();
    assert_data(&reopened, &original, 12).await;
}

#[tokio::test]
async fn no_overwrite_and_failed_copy_leaves_old_database_writable() {
    let root = tempdir().unwrap();
    let default = root.path().join("default");
    let target = root.path().join("other");
    fs::create_dir(&target).unwrap();
    let state = DatabaseState::open(default.clone()).await.unwrap();
    seed(&state, &root.path().join("original.pdf")).await;
    assert!(state.relocate(default.clone()).await.unwrap().is_default);
    assert!(state.relocate(PathBuf::from(".")).await.is_err());
    for name in [
        "smartreader.sqlite3",
        "smartreader.sqlite3-wal",
        "smartreader.sqlite3-shm",
        "smartreader.sqlite3-journal",
    ] {
        let file = target.join(name);
        fs::write(&file, b"existing").unwrap();
        assert!(state.relocate(target.clone()).await.is_err());
        assert_eq!(fs::read(&file).unwrap(), b"existing");
        fs::remove_file(file).unwrap();
    }
    fs::remove_file(default.join("cache/old.pdf")).unwrap();
    assert!(state.relocate(target.clone()).await.is_err());
    assert!(!default.join(POINTER).exists());
    assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
    db::save_preferences_tx(&state.active.read().await.rb, &json!({"still":"writable"}))
        .await
        .unwrap();
    assert_eq!(
        db::load_preferences_tx(&state.active.read().await.rb)
            .await
            .unwrap(),
        Some(json!({"still":"writable"}))
    );
}

#[tokio::test]
async fn failed_pointer_write_undoes_staged_files_and_keeps_originals() {
    let root = tempdir().unwrap();
    let default = root.path().join("default");
    let other = root.path().join("other");
    fs::create_dir(&other).unwrap();
    let state = DatabaseState::open(default.clone()).await.unwrap();
    let original = root.path().join("original.pdf");
    seed(&state, &original).await;
    fs::create_dir(default.join(POINTER)).unwrap();
    assert!(state.relocate(other.clone()).await.is_err());
    assert_data(&state, &original, 11).await;
    assert_eq!(fs::read_dir(&other).unwrap().count(), 0);
    fs::remove_dir(default.join(POINTER)).unwrap();
    state.relocate(other).await.unwrap();
    assert_data(&state, &original, 11).await;
}

#[tokio::test]
async fn missing_disk_or_bad_pointer_never_initializes_an_empty_library() {
    let root = tempdir().unwrap();
    let default = root.path().join("default");
    let other = root.path().join("other");
    fs::create_dir(&other).unwrap();
    let state = DatabaseState::open(default.clone()).await.unwrap();
    state.relocate(other.clone()).await.unwrap();
    drop(state);
    fs::rename(&other, root.path().join("unmounted")).unwrap();
    assert!(DatabaseState::open(default.clone()).await.is_err());
    assert!(!other.exists());
    fs::write(default.join(POINTER), b"invalid").unwrap();
    assert!(DatabaseState::open(default.clone()).await.is_err());
    assert!(!default.join("smartreader.sqlite3").exists());
}

#[tokio::test]
async fn migration_waits_for_existing_writer_and_routes_queued_updates_to_new_file() {
    let root = tempdir().unwrap();
    let default = root.path().join("app");
    let other = root.path().join("new");
    fs::create_dir(&other).unwrap();
    let state = DatabaseState::open(default.clone()).await.unwrap();
    let writer = state.active.read().await;
    let migration = state.relocate(other.clone());
    tokio::pin!(migration);
    tokio::select! {
        biased;
        _ = &mut migration => panic!("migration passed an active command"),
        _ = tokio::task::yield_now() => {}
    }
    assert!(state.relocate(other.clone()).await.is_err());
    db::save_preferences_tx(&writer.rb, &json!({"page": 41}))
        .await
        .unwrap();
    let queued = async {
        let active = state.active.read().await;
        assert_eq!(active.directory, other.canonicalize().unwrap());
        assert_eq!(
            db::load_preferences_tx(&active.rb).await.unwrap(),
            Some(json!({"page": 41}))
        );
        db::save_preferences_tx(&active.rb, &json!({"page": 42}))
            .await
            .unwrap();
    };
    drop(writer);
    let ((), result) = tokio::join!(biased; queued, &mut migration);
    result.unwrap();
    let reopened = DatabaseState::open(default).await.unwrap();
    assert_eq!(
        db::load_preferences_tx(&reopened.active.read().await.rb)
            .await
            .unwrap(),
        Some(json!({"page": 42}))
    );
}

#[tokio::test]
async fn moving_storage_preserves_the_hnsw_partition_without_rebuilding_it() {
    use crate::knowledge_vectors::{
        build_and_save, search_scope, CacheKey, VectorCache, VectorScope,
    };

    let root = tempdir().unwrap();
    let default = root.path().join("default");
    let other = root.path().join("external");
    fs::create_dir(&other).unwrap();
    let state = DatabaseState::open(default.clone()).await.unwrap();
    let id = "a".repeat(64);
    let key = CacheKey {
        paper_id: id.clone(),
        model_key: "b".repeat(64),
        content_key: "c".repeat(64),
    };
    let scope = || VectorScope {
        query: vec![0.0, 1.0],
        limit: 1,
        model_key: key.model_key.clone(),
        paper_ids: vec![id.clone()],
        entries: vec![],
    };
    let digest = "SELECT hnsw_digest FROM knowledge_vector_cache";
    let expected = {
        let active = state.active.read().await;
        active
            .rb
            .exec(
                "UPDATE research_library_state SET data_json=?1 WHERE id=1",
                sql_params![json!({"papers":[{"id":id,"kind":"plain"}]}).to_string()],
            )
            .await
            .unwrap();
        build_and_save(
            &active.rb,
            &active.indexes,
            VectorCache {
                key: key.clone(),
                vectors: vec![vec![1.0, 0.0], vec![0.0, 2.0]],
            },
        )
        .await
        .unwrap();
        sql::scalar::<Vec<u8>>(&active.rb, digest, vec![])
            .await
            .unwrap()
    };
    state.relocate(other).await.unwrap();
    drop(state);
    let reopened = DatabaseState::open(default).await.unwrap();
    let active = reopened.active.read().await;
    assert_eq!(
        sql::scalar::<Vec<u8>>(&active.rb, digest, vec![])
            .await
            .unwrap(),
        expected
    );
    active
        .rb
        .exec("PRAGMA query_only = ON", vec![])
        .await
        .unwrap();
    let mut indexes = active.indexes.lock().await;
    let hits = search_scope(&mut indexes, &active.rb, scope())
        .await
        .unwrap();
    assert_eq!(hits[0].id, format!("{id}:1"));
}

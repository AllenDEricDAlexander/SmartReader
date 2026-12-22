use crate::{db::DatabaseState, sql, sql_params};
use rbatis::executor::RBatisTxExecutorGuard;
use rbatis::{Executor, RBatis};
use rbs::Value as SqlValue;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use tauri::State;

const MAX_ID_BYTES: usize = 160;
const MAX_STATE_BYTES: usize = 64 * 1024 * 1024;
const MAX_FILE_BYTES: usize = 256 * 1024 * 1024;
const MAX_BATCH_BYTES: usize = 512 * 1024 * 1024;
const MAX_BATCH_FILES: usize = 512;
const MAX_MANIFEST_BYTES: usize = MAX_STATE_BYTES + MAX_BATCH_FILES * 200;
const BINARY_HEADER_BYTES: usize = 8;
// Revisions cross the JavaScript IPC boundary and must remain exact integers.
const MAX_REVISION: u64 = 9_007_199_254_740_991;

#[derive(Debug, thiserror::Error)]
pub enum LibraryStorageError {
    #[error("database error: {0}")]
    Rbatis(#[from] rbatis::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("LIBRARY_INVALID_INPUT: {0}")]
    InvalidInput(&'static str),
    #[error("LIBRARY_CONFLICT: expected revision {expected}, current revision {current}; reload the library before saving"
    )]
    Conflict { expected: u64, current: u64 },
    #[error("LIBRARY_FILE_MISSING: the imported library file does not exist")]
    MissingFile,
}

impl serde::Serialize for LibraryStorageError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStorageSnapshot {
    pub revision: u64,
    pub data: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBlobMutation {
    pub id: String,
    /// None deletes the stored payload; Some replaces it, including encrypted bytes.
    pub bytes: Option<Vec<u8>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BinaryLibraryManifest {
    expected_revision: u64,
    data: Value,
    blobs: Vec<BinaryBlobDescriptor>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BinaryBlobDescriptor {
    id: String,
    byte_length: BinaryBlobLength,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum BinaryBlobLength {
    Bytes(u64),
    Delete(()),
}

struct BinaryLibraryWrite {
    expected_revision: u64,
    data: Value,
    blobs: Vec<LibraryBlobMutation>,
}

#[tauri::command]
pub async fn read_library_storage(
    state: State<'_, DatabaseState>,
) -> Result<LibraryStorageSnapshot, LibraryStorageError> {
    read_snapshot(&state.active.read().await.rb).await
}

#[tauri::command]
pub async fn write_library_storage(
    state: State<'_, DatabaseState>,
    expected_revision: u64,
    data: Value,
    blobs: Vec<LibraryBlobMutation>,
) -> Result<u64, LibraryStorageError> {
    let active = state.active.read().await;
    // Serialize membership transitions with searches, including cold graph
    // builds that deliberately run outside a database transaction.
    let mut indexes = active.indexes.lock().await;
    indexes.retain_public(&data);
    write_snapshot(&active.rb, expected_revision, data, blobs).await
}

#[tauri::command]
pub async fn write_library_storage_binary(
    state: State<'_, DatabaseState>,
    request: tauri::ipc::Request<'_>,
) -> Result<u64, LibraryStorageError> {
    let parsed = parse_binary_request(request.body())?;
    write_library_storage(state, parsed.expected_revision, parsed.data, parsed.blobs).await
}

#[tauri::command]
pub async fn read_library_file(
    state: State<'_, DatabaseState>,
    id: String,
) -> Result<tauri::ipc::Response, LibraryStorageError> {
    Ok(tauri::ipc::Response::new(read_file(&state.active.read().await.rb, &id).await?))
}

async fn read_snapshot(rb: &RBatis) -> Result<LibraryStorageSnapshot, LibraryStorageError> {
    #[derive(Deserialize)]
    struct StoredSnapshot {
        revision: u64,
        data_json: Option<rbdc::types::Bytes>,
    }

    // Preserve SQL NULL separately from the JSON literal "null" while the
    // driver interprets JSON-shaped SQLite TEXT values.
    let rows: Vec<StoredSnapshot> = rb
        .exec_decode(
            "SELECT revision, CAST(data_json AS BLOB) AS data_json FROM research_library_state WHERE id = 1",
            vec![],
        )
        .await?;
    let StoredSnapshot {
        revision,
        data_json,
    } = rows
        .into_iter()
        .next()
        .ok_or_else(|| rbatis::Error::from("Query returned no rows"))?;
    Ok(LibraryStorageSnapshot {
        revision,
        data: data_json
            .map(|json| serde_json::from_slice(json.as_ref()))
            .transpose()?,
    })
}

fn parse_binary_request(
    body: &tauri::ipc::InvokeBody,
) -> Result<BinaryLibraryWrite, LibraryStorageError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = body else {
        return Err(LibraryStorageError::InvalidInput(
            "binary library writes require a raw IPC body",
        ));
    };
    if bytes.len() < BINARY_HEADER_BYTES
        || bytes.len() > BINARY_HEADER_BYTES + MAX_MANIFEST_BYTES + MAX_BATCH_BYTES
        || &bytes[..4] != b"SRL1"
    {
        return Err(LibraryStorageError::InvalidInput(
            "invalid binary library frame header or size",
        ));
    }
    let manifest_length = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    let manifest_end = BINARY_HEADER_BYTES
        .checked_add(manifest_length)
        .filter(|end| manifest_length <= MAX_MANIFEST_BYTES && *end <= bytes.len())
        .ok_or(LibraryStorageError::InvalidInput(
            "binary library manifest is oversized or truncated",
        ))?;
    let manifest: BinaryLibraryManifest =
        serde_json::from_slice(&bytes[BINARY_HEADER_BYTES..manifest_end])
            .map_err(|_| LibraryStorageError::InvalidInput("invalid binary library manifest"))?;
    if manifest.expected_revision >= MAX_REVISION || manifest.blobs.len() > MAX_BATCH_FILES {
        return Err(LibraryStorageError::InvalidInput(
            "binary library revision or file count exceeds the supported range",
        ));
    }
    let state_length = serde_json::to_vec(&manifest.data)
        .map_err(|_| LibraryStorageError::InvalidInput("invalid library state"))?
        .len();
    if state_length > MAX_STATE_BYTES {
        return Err(LibraryStorageError::InvalidInput(
            "library state exceeds 64 MiB",
        ));
    }
    let mut offset = manifest_end;
    let mut batch_bytes = 0usize;
    let mut ids = HashSet::new();
    let mut payloads = Vec::with_capacity(manifest.blobs.len());
    for blob in manifest.blobs {
        validate_id(&blob.id)?;
        if !ids.insert(blob.id.clone()) {
            return Err(LibraryStorageError::InvalidInput(
                "a save cannot change the same file id twice",
            ));
        }
        let range = match blob.byte_length {
            BinaryBlobLength::Delete(()) => None,
            BinaryBlobLength::Bytes(length) => {
                let length = usize::try_from(length)
                    .ok()
                    .filter(|length| *length <= MAX_FILE_BYTES)
                    .ok_or(LibraryStorageError::InvalidInput(
                        "an imported file exceeds 256 MiB",
                    ))?;
                batch_bytes = batch_bytes
                    .checked_add(length)
                    .filter(|total| *total <= MAX_BATCH_BYTES)
                    .ok_or(LibraryStorageError::InvalidInput(
                        "the imported files in one save exceed 512 MiB",
                    ))?;
                let end = offset
                    .checked_add(length)
                    .ok_or(LibraryStorageError::InvalidInput(
                        "binary file payload length exceeds the supported range",
                    ))?;
                let range = offset..end;
                offset = end;
                Some(range)
            }
        };
        payloads.push((blob.id, range));
    }
    if offset != bytes.len() {
        return Err(LibraryStorageError::InvalidInput(
            "binary file payload is truncated or has trailing bytes",
        ));
    }
    // Validate every descriptor and the complete frame before allocating any
    // file copies. The existing transaction path owns these raw byte buffers.
    let blobs = payloads
        .into_iter()
        .map(|(id, range)| LibraryBlobMutation {
            id,
            bytes: range.map(|range| bytes[range].to_vec()),
        })
        .collect();
    Ok(BinaryLibraryWrite {
        expected_revision: manifest.expected_revision,
        data: manifest.data,
        blobs,
    })
}

async fn write_snapshot(
    rb: &RBatis,
    expected_revision: u64,
    data: Value,
    blobs: Vec<LibraryBlobMutation>,
) -> Result<u64, LibraryStorageError> {
    if expected_revision >= MAX_REVISION {
        return Err(LibraryStorageError::InvalidInput(
            "revision exceeds the supported range",
        ));
    }
    validate_blob_mutations(&blobs)?;
    let data_json = serde_json::to_string(&data)?;
    if data_json.len() > MAX_STATE_BYTES {
        return Err(LibraryStorageError::InvalidInput(
            "library state exceeds 64 MiB",
        ));
    }

    // State and all file changes commit together, so an encryption or import save
    // cannot leave metadata pointing at a half-written set of files.
    let transaction = sql::begin(rb).await?;
    let result = write_snapshot_tx(&transaction, expected_revision, data, data_json, blobs).await;
    let (revision, checkpoint) = sql::finish(&transaction, result).await?;
    if checkpoint {
        // secure_delete clears cells in the newly written page versions. The
        // earlier versions in the database/WAL remain until this checkpoint.
        let checkpoint = sql::one(&transaction, "PRAGMA wal_checkpoint(TRUNCATE)", vec![])
            .await
            .and_then(|row| row.get::<i64>(0));
        if !matches!(checkpoint, Ok(0)) {
            // The revision is already committed. Preserve the successful CAS
            // result, including when an external reader delays the checkpoint.
            eprintln!("Library database WAL truncation was deferred.");
        }
    }
    Ok(revision)
}

async fn write_snapshot_tx(
    transaction: &RBatisTxExecutorGuard,
    expected_revision: u64,
    data: Value,
    data_json: String,
    blobs: Vec<LibraryBlobMutation>,
) -> Result<(u64, bool), LibraryStorageError> {
    // Replacing an imported plaintext payload with encrypted bytes must also
    // clear its old SQLite cells instead of leaving plaintext in free pages.
    transaction
        .exec("PRAGMA secure_delete = ON", vec![])
        .await?;
    let current_revision: u64 = sql::scalar(
        transaction,
        "SELECT revision FROM research_library_state WHERE id = 1",
        vec![],
    )
        .await?;
    if current_revision != expected_revision {
        return Err(LibraryStorageError::Conflict {
            expected: expected_revision,
            current: current_revision,
        });
    }
    let checkpoint = needs_secure_checkpoint(transaction, &data, &blobs).await?;
    for blob in blobs {
        match blob.bytes {
            Some(bytes) => {
                // RBatis interceptors clone the argument list. Bind the file
                // on this transaction's reserved connection to avoid a second
                // allocation for a PDF of up to 256 MiB.
                let mut connection = transaction.tx.conn_executor.conn.lock().await;
                connection
                    .exec(
                        "INSERT INTO research_library_files (id, bytes) VALUES (?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET bytes = excluded.bytes",
                        vec![SqlValue::String(blob.id), SqlValue::Binary(bytes)],
                    )
                    .await?;
            }
            None => {
                transaction
                    .exec(
                        "DELETE FROM research_library_files WHERE id = ?1",
                        vec![SqlValue::String(blob.id)],
                    )
                    .await?;
            }
        }
    }
    let next_revision = current_revision + 1;
    crate::knowledge_hypergraph::invalidate_changed_sources(transaction, &data).await?;
    transaction
        .exec(
            "UPDATE research_library_state SET revision = ?1, data_json = ?2 WHERE id = 1",
            vec![SqlValue::U64(next_revision), SqlValue::String(data_json)],
        )
        .await?;
    // Encryption, deletion and retrieval exclusion remove both durable indexes
    // in the same transaction as the library state transition. The metadata
    // delete trigger also removes the FTS5 postings.
    for table in ["knowledge_vector_cache", "knowledge_chunks"] {
        transaction
            .exec(
                &format!(
                    "DELETE FROM {table} WHERE paper_id NOT IN (
                SELECT json_extract(value, '$.id') FROM json_each(
                    (SELECT data_json FROM research_library_state WHERE id = 1), '$.papers')
                WHERE json_extract(value, '$.kind') = 'plain'
                  AND json_type(value, '$.id') = 'text'
                  AND coalesce(json_extract(value, '$.paper.knowledgeExcluded'), 0) = 0
            )"
                ),
                vec![],
            )
            .await?;
    }
    crate::knowledge_hypergraph::prune_graphs(transaction).await?;
    Ok((next_revision, checkpoint))
}

async fn needs_secure_checkpoint(
    transaction: &dyn Executor,
    data: &Value,
    blobs: &[LibraryBlobMutation],
) -> Result<bool, LibraryStorageError> {
    if !blobs.is_empty() {
        let ids = serde_json::to_string(&blobs.iter().map(|blob| &blob.id).collect::<Vec<_>>())?;
        if sql::scalar::<bool>(
            transaction,
            "SELECT EXISTS (
                SELECT 1 FROM research_library_files
                WHERE id IN (SELECT value FROM json_each(?1))
            )",
            sql_params![ids],
        )
            .await?
        {
            return Ok(true);
        }
    }
    let encrypted_ids = data["papers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|paper| paper["kind"] == "encrypted")
        .filter_map(|paper| paper["id"].as_str())
        .collect::<Vec<_>>();
    if encrypted_ids.is_empty() {
        return Ok(false);
    }
    let ids = serde_json::to_string(&encrypted_ids)?;
    Ok(sql::scalar(
        transaction,
        "SELECT EXISTS (
            SELECT 1 FROM json_each(
                (SELECT data_json FROM research_library_state WHERE id = 1), '$.papers'
            ) paper
            WHERE CASE WHEN paper.type = 'object' THEN
                json_extract(paper.value, '$.kind') = 'plain'
                AND json_extract(paper.value, '$.id') IN (SELECT value FROM json_each(?1))
            ELSE 0 END
        )",
        sql_params![ids],
    )
        .await?)
}

async fn read_file(rb: &RBatis, id: &str) -> Result<Vec<u8>, LibraryStorageError> {
    validate_id(id)?;
    let rows = rb
        .query(
            "SELECT bytes FROM research_library_files WHERE id = ?1",
            sql_params![id],
        )
        .await?;
    let SqlValue::Array(rows) = rows else {
        return Err(rbatis::Error::from("Invalid library file query result").into());
    };
    // Move the BLOB out of the query result into the binary IPC response.
    match rows.into_iter().next() {
        None => Err(LibraryStorageError::MissingFile),
        Some(SqlValue::Map(row)) => match row.into_iter().next() {
            Some((_, SqlValue::Binary(bytes))) => Ok(bytes),
            _ => Err(rbatis::Error::from("Library file is not stored as a BLOB").into()),
        },
        Some(_) => Err(rbatis::Error::from("Invalid library file row").into()),
    }
}

fn validate_id(id: &str) -> Result<(), LibraryStorageError> {
    if id.is_empty()
        || id.len() > MAX_ID_BYTES
        || id.contains("..")
        || !id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_-:.".contains(&byte))
    {
        return Err(LibraryStorageError::InvalidInput(
            "file id must be a 1-160 character key, not a file path",
        ));
    }
    Ok(())
}

fn validate_blob_mutations(blobs: &[LibraryBlobMutation]) -> Result<(), LibraryStorageError> {
    if blobs.len() > MAX_BATCH_FILES {
        return Err(LibraryStorageError::InvalidInput(
            "a save may contain at most 512 file changes",
        ));
    }
    let mut ids = HashSet::new();
    let mut batch_bytes = 0usize;
    for blob in blobs {
        validate_id(&blob.id)?;
        if !ids.insert(&blob.id) {
            return Err(LibraryStorageError::InvalidInput(
                "a save cannot change the same file id twice",
            ));
        }
        if let Some(bytes) = &blob.bytes {
            if bytes.len() > MAX_FILE_BYTES {
                return Err(LibraryStorageError::InvalidInput(
                    "an imported file exceeds 256 MiB",
                ));
            }
            batch_bytes += bytes.len();
            if batch_bytes > MAX_BATCH_BYTES {
                return Err(LibraryStorageError::InvalidInput(
                    "the imported files in one save exceed 512 MiB",
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{apply_migrations, open_database, open_memory};
    use serde_json::json;

    async fn test_connection() -> RBatis {
        let connection = open_memory().await;
        apply_migrations(&connection)
            .await
            .expect("migrations apply");
        connection
    }

    #[tokio::test]
    async fn restores_saved_chat_context_after_reopening_the_sqlite_file() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory =
            std::env::temp_dir().join(format!("smartreader-chat-{}-{stamp}", std::process::id()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("chat.sqlite3");
        let saved = json!({
            "schemaVersion": 1, "papers": [], "folders": [],
            "ai": {"providers": [], "activeProviderId": null, "autoEnrich": false},
            "aiSession": {
                "kind": "plain", "paperIds": [],
                "session": {
                    "messages": [
                        {"id": 1, "role": "user", "contextKey": "direct", "content": "前一个问题"},
                        {"id": 2, "role": "assistant", "contextKey": "direct", "content": "前一个回答", "model": "configured-model"}
                    ],
                    "draft": "继续追问", "scope": "all", "selectedPaperIds": [],
                    "fileQuery": "", "mode": "direct"
                }
            }
        });
        {
            let connection = open_database(&path).await.unwrap();
            let frame = binary_frame(
                json!({"expectedRevision": 0, "data": saved, "blobs": []}),
                &[],
            );
            assert_eq!(write_binary_frame(&connection, frame).await.unwrap(), 1);
        }
        {
            let connection = open_database(&path).await.unwrap();
            let restored = read_snapshot(&connection).await.unwrap();
            assert_eq!(restored.revision, 1);
            assert_eq!(restored.data, Some(saved.clone()));
            let mut history = saved.clone();
            let mut first = history
                .as_object_mut()
                .unwrap()
                .remove("aiSession")
                .unwrap();
            first["session"]["title"] = json!("已重命名的科研讨论");
            history["aiConversations"] = json!({
                "activeId": "second", "groups": [{"id": "archive", "name": "归档", "collapsed": true}, {"id": "research", "name": "研究讨论", "collapsed": false}], "entries": [
                    {"id": "first", "createdAt": "2026-10-23", "updatedAt": "2026-10-23", "session": first, "pinned": true, "pinOrder": 1,
                        "groupId": "research", "selection": {"providerId": "provider-one", "model": "model-one"}},
                    {"id": "second", "createdAt": "2026-10-23", "updatedAt": "2026-10-23", "session": null, "pinned": false,
                        "groupId": "archive", "selection": {"providerId": "provider-two", "model": "model-two"}},
                    {"id": "third", "createdAt": "2026-10-23", "updatedAt": "2026-10-23", "session": null, "pinned": true, "pinOrder": 0,
                        "selection": {"providerId": "provider-three", "model": "model-three"}}
                ]
            });
            write_snapshot(&connection, 1, history, vec![])
                .await
                .unwrap();
        }
        {
            let connection = open_database(&path).await.unwrap();
            let restored = read_snapshot(&connection).await.unwrap().data.unwrap();
            assert_eq!(restored["aiConversations"]["activeId"], "second");
            assert_eq!(restored["aiConversations"]["groups"][0]["id"], "archive");
            assert_eq!(restored["aiConversations"]["groups"][1]["id"], "research");
            assert_eq!(restored["aiConversations"]["groups"][0]["collapsed"], true);
            assert_eq!(restored["aiConversations"]["groups"][1]["collapsed"], false);
            assert_eq!(restored["aiConversations"]["groups"][1]["name"], "研究讨论");
            assert_eq!(
                restored["aiConversations"]["entries"][0]["groupId"],
                "research"
            );
            assert_eq!(
                restored["aiConversations"]["entries"][1]["groupId"],
                "archive"
            );
            assert_eq!(restored["aiConversations"]["entries"][0]["pinned"], true);
            assert_eq!(restored["aiConversations"]["entries"][1]["pinned"], false);
            assert_eq!(restored["aiConversations"]["entries"][0]["pinOrder"], 1);
            assert_eq!(restored["aiConversations"]["entries"][2]["pinOrder"], 0);
            assert_eq!(
                restored["aiConversations"]["entries"][0]["selection"]["model"],
                "model-one"
            );
            assert_eq!(
                restored["aiConversations"]["entries"][1]["selection"]["providerId"],
                "provider-two"
            );
            assert_eq!(
                restored["aiConversations"]["entries"]
                    .as_array()
                    .unwrap()
                    .len(),
                3
            );
            let mut expected = saved["aiSession"].clone();
            expected["session"]["title"] = json!("已重命名的科研讨论");
            assert_eq!(
                restored["aiConversations"]["entries"][0]["session"],
                expected
            );
        }
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    #[ignore = "started only by scripts/qa/verify-knowledge.ts"]
    async fn native_knowledge_qa_bridge() {
        use crate::ai_http::AiHttpState;
        use crate::knowledge_hypergraph::{
            delete_graphs, graph_stats, overview_graph, save_graph, search_graph,
        };
        use crate::knowledge_vectors::{
            build_and_save, cache_status, chunk_cache_status, delete_chunks, read_cache, save_chunks,
            search_hybrid, search_scope, IndexCache,
        };
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::path::PathBuf;
        use std::time::Duration;

        let path = PathBuf::from(std::env::var("SMARTREADER_KNOWLEDGE_QA_DB").unwrap());
        assert_eq!(path.file_name().unwrap(), "qa.sqlite");
        let parent = path.parent().unwrap().canonicalize().unwrap();
        assert!(parent
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("smartreader-knowledge-"));
        assert_eq!(
            parent.parent().unwrap().canonicalize().unwrap(),
            std::env::temp_dir().canonicalize().unwrap()
        );
        assert!(
            !path.exists(),
            "QA bridge only creates its own new temporary database"
        );
        let mut connection = open_database(&path).await.unwrap();
        let mut indexes = tokio::sync::Mutex::new(IndexCache::default());
        let port = std::env::var("SMARTREADER_KNOWLEDGE_QA_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let http = AiHttpState::new();
        println!("KNOWLEDGE_QA_READY");
        std::io::stdout().flush().unwrap();
        loop {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            let mut packet = Vec::new();
            let mut buffer = [0u8; 8192];
            let body_start;
            loop {
                let length = stream.read(&mut buffer).unwrap();
                assert!(length > 0);
                packet.extend_from_slice(&buffer[..length]);
                assert!(packet.len() <= 16 * 1024 * 1024);
                if let Some(end) = packet.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&packet[..end]);
                    let length = headers
                        .lines()
                        .find_map(|line| {
                            line.split_once(':').and_then(|(name, value)| {
                                name.eq_ignore_ascii_case("content-length")
                                    .then(|| value.trim().parse::<usize>().unwrap())
                            })
                        })
                        .unwrap();
                    if packet.len() >= end + 4 + length {
                        body_start = end + 4;
                        break;
                    }
                }
            }
            let request: Value = serde_json::from_slice(&packet[body_start..]).unwrap();
            let command = request["command"].as_str().unwrap();
            let args = &request["args"];
            let result: Result<Value, String> = async {
                let value = match command {
                    "ai_http_request" => serde_json::to_value(
                        http.request(
                            serde_json::from_value(args["request"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "read_library_storage" => {
                        serde_json::to_value(read_snapshot(&connection).await.map_err(|e| e.to_string())?)
                    }
                    "write_library_storage_binary" => {
                        let bytes = serde_json::from_value::<Vec<u8>>(args["frame"].clone())
                            .map_err(|e| e.to_string())?;
                        let parsed = parse_binary_request(&tauri::ipc::InvokeBody::Raw(bytes))
                            .map_err(|e| e.to_string())?;
                        indexes.get_mut().retain_public(&parsed.data);
                        serde_json::to_value(
                            write_snapshot(&connection, parsed.expected_revision, parsed.data, parsed.blobs).await
                                .map_err(|e| e.to_string())?,
                        )
                    }
                    "read_library_file" => serde_json::to_value(
                        read_file(&connection, args["id"].as_str().unwrap()).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "read_knowledge_cache" => serde_json::to_value(
                        read_cache(
                            &connection,
                            serde_json::from_value(args["key"].clone()).unwrap(),
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "write_knowledge_cache" => {
                        build_and_save(
                            &connection,
                            &indexes,
                            serde_json::from_value(args["cache"].clone()).unwrap(),
                        ).await
                            .map_err(|e| e.to_string())?;
                        Ok(Value::Null)
                    }
                    "search_knowledge_scope" => serde_json::to_value(
                        search_scope(
                            indexes.get_mut(),
                            &connection,
                            serde_json::from_value(args["scope"].clone()).unwrap(),
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "knowledge_cache_status" => serde_json::to_value(
                        cache_status(
                            &connection,
                            serde_json::from_value(args["paperIds"].clone()).unwrap(),
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "knowledge_chunk_cache_status" => serde_json::to_value(
                        chunk_cache_status(
                            &connection,
                            serde_json::from_value(args["keys"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "save_knowledge_chunks" => {
                        save_chunks(
                            &connection,
                            serde_json::from_value(args["batch"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?;
                        Ok(Value::Null)
                    }
                    "delete_knowledge_chunks" => {
                        delete_chunks(
                            &connection,
                            serde_json::from_value(args["paperIds"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?;
                        Ok(Value::Null)
                    }
                    "search_knowledge_hybrid" => serde_json::to_value(
                        search_hybrid(
                            indexes.get_mut(),
                            &connection,
                            serde_json::from_value(args["scope"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "save_paper_hypergraph" => {
                        save_graph(
                            &connection,
                            serde_json::from_value(args["batch"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?;
                        Ok(Value::Null)
                    }
                    "delete_paper_hypergraph" => {
                        delete_graphs(
                            &connection,
                            serde_json::from_value(args["paperIds"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?;
                        Ok(Value::Null)
                    }
                    "get_hypergraph_stats" => serde_json::to_value(
                        graph_stats(
                            &connection,
                            serde_json::from_value(args["paperIds"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "search_hypergraph_scope" => serde_json::to_value(
                        search_graph(
                            &connection,
                            serde_json::from_value(args["scope"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "list_hypergraph_overview" => serde_json::to_value(
                        overview_graph(
                            &connection,
                            serde_json::from_value(args["scope"].clone())
                                .map_err(|e| e.to_string())?,
                        ).await
                            .map_err(|e| e.to_string())?,
                    ),
                    "_qa_reopen" => {
                        *indexes.get_mut() = IndexCache::default();
                        drop(std::mem::take(&mut connection));
                        connection = open_database(&path).await.unwrap();
                        Ok(Value::Null)
                    }
                    "_qa_hnsw_indexes" => {
                        // Only the tiny synthetic fixtures used by this bridge are
                        // read back. Compare bytes to prove native cache recovery
                        // preserves the original vectors and fingerprints.
                        let rows = sql::rows(&connection,
                            "SELECT paper_id, model_key, content_key, dimension, chunk_count,
                                    CAST(hex(vectors) AS BLOB) AS vectors_hex,
                                    CASE WHEN hnsw_graph IS NOT NULL THEN CAST(hex(hnsw_graph) AS BLOB) END AS graph_hex,
                                    CASE WHEN hnsw_digest IS NOT NULL THEN CAST(hex(hnsw_digest) AS BLOB) END AS digest_hex
                             FROM knowledge_vector_cache ORDER BY paper_id, model_key, content_key",
                            vec![]).await.unwrap();
                        Ok(json!(rows.iter().map(|row| json!({
                            "paperId": row.get::<String>(0).unwrap(),
                            "modelKey": row.get::<String>(1).unwrap(),
                            "contentKey": row.get::<String>(2).unwrap(),
                            "dimension": row.get::<usize>(3).unwrap(),
                            "chunkCount": row.get::<usize>(4).unwrap(),
                            "vectors": row.get::<String>(5).unwrap(),
                            "graph": row.get::<Option<String>>(6).unwrap(),
                            "digest": row.get::<Option<String>>(7).unwrap(),
                        })).collect::<Vec<_>>()))
                    }
                    "_qa_damage_hnsw" => {
                        let query = match args["kind"].as_str() {
                            Some("missing") => "UPDATE knowledge_vector_cache SET hnsw_graph=NULL, hnsw_digest=NULL WHERE paper_id=?1",
                            // Correct magic followed by an invalid topology.
                            Some("corrupt") => "UPDATE knowledge_vector_cache SET hnsw_graph=X'5352484E53573031FF' WHERE paper_id=?1",
                            _ => return Err("Unsupported QA index damage".into()),
                        };
                        let updated = connection.exec(query, sql_params![args["paperId"].as_str().unwrap()])
                            .await.map_err(|e| e.to_string())?;
                        assert_eq!(updated.rows_affected, 1);
                        Ok(Value::Null)
                    }
                    "_qa_counts" => Ok(json!({
                        "caches": sql::scalar::<i64>(&connection, "SELECT count(*) FROM knowledge_vector_cache", vec![]).await.unwrap(),
                        "hnswIndexes": sql::scalar::<i64>(&connection, "SELECT count(*) FROM knowledge_vector_cache WHERE typeof(hnsw_graph)='blob' AND substr(hnsw_graph, 1, 8)=X'5352484E53573031' AND length(hnsw_graph)>8 AND typeof(hnsw_digest)='blob' AND length(hnsw_digest)=32", vec![]).await.unwrap(),
                        "hnswMigration": sql::scalar::<bool>(&connection, "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='012_knowledge_hnsw')", vec![]).await.unwrap(),
                        "chunks": sql::scalar::<i64>(&connection, "SELECT count(*) FROM knowledge_chunks", vec![]).await.unwrap(),
                        "kgPapers": sql::scalar::<i64>(&connection, "SELECT count(*) FROM kg_paper_status", vec![]).await.unwrap(),
                        "kgEntities": sql::scalar::<i64>(&connection, "SELECT count(*) FROM kg_entities", vec![]).await.unwrap(),
                        "kgHyperedges": sql::scalar::<i64>(&connection, "SELECT count(*) FROM kg_hyperedges", vec![]).await.unwrap(),
                        "kgMembers": sql::scalar::<i64>(&connection, "SELECT count(*) FROM kg_hyperedge_members", vec![]).await.unwrap(),
                        "kgCommunities": sql::scalar::<i64>(&connection, "SELECT count(*) FROM kg_communities", vec![]).await.unwrap(),
                        "migrations": sql::scalar::<i64>(&connection, "SELECT count(*) FROM schema_migrations", vec![]).await.unwrap(),
                    })),
                    "_qa_close" => Ok(Value::Null),
                    _ => return Err("Unsupported QA command".into()),
                };
                value.map_err(|e| e.to_string())
            }.await;
            let body = serde_json::to_string(&match result {
                Ok(value) => json!({"data":value}),
                Err(error) => json!({"error":error}),
            })
                .unwrap();
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            if command == "_qa_close" {
                break;
            }
        }
    }

    #[tokio::test]
    async fn encryption_and_deletion_remove_vector_caches_atomically() {
        use crate::knowledge_vectors::{save_cache, CacheKey, VectorCache};
        let connection = test_connection().await;
        let id = "a".repeat(64);
        write_snapshot(
            &connection,
            0,
            json!({"papers":[{"id":id,"kind":"plain"}]}),
            vec![blob(&id, Some(b"PDF"))],
        )
            .await
            .unwrap();
        save_cache(
            &connection,
            VectorCache {
                key: CacheKey {
                    paper_id: id.clone(),
                    model_key: "b".repeat(64),
                    content_key: "c".repeat(64),
                },
                vectors: vec![vec![1.0, 0.0]],
            },
        )
            .await
            .unwrap();
        let encrypted = json!({"papers":[{"id":id,"kind":"encrypted"}]});
        assert!(write_snapshot(&connection, 99, encrypted.clone(), vec![])
            .await
            .is_err());
        assert_eq!(
            sql::scalar::<i64>(
                &connection,
                "SELECT count(*) FROM knowledge_vector_cache",
                vec![]
            )
                .await
                .unwrap(),
            1
        );
        write_snapshot(&connection, 1, encrypted, vec![blob(&id, Some(b"CIPHER"))])
            .await
            .unwrap();
        assert_eq!(
            sql::scalar::<i64>(
                &connection,
                "SELECT count(*) FROM knowledge_vector_cache",
                vec![]
            )
                .await
                .unwrap(),
            0
        );
        write_snapshot(
            &connection,
            2,
            json!({"papers":[{"id":id,"kind":"plain"}]}),
            vec![],
        )
            .await
            .unwrap();
        save_cache(
            &connection,
            VectorCache {
                key: CacheKey {
                    paper_id: id.clone(),
                    model_key: "b".repeat(64),
                    content_key: "c".repeat(64),
                },
                vectors: vec![vec![1.0, 0.0]],
            },
        )
            .await
            .unwrap();
        write_snapshot(&connection, 3, json!({"papers":[]}), vec![blob(&id, None)])
            .await
            .unwrap();
        assert_eq!(
            sql::scalar::<i64>(
                &connection,
                "SELECT count(*) FROM knowledge_vector_cache",
                vec![]
            )
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn snapshot_transition_removes_durable_fts_terms_and_vectors_or_rolls_back_all_changes() {
        use crate::knowledge_vectors::{
            save_cache, save_chunks, CacheKey, KnowledgeError, VectorCache,
        };
        let connection = test_connection().await;
        let id = "a".repeat(64);
        let content_key = "c".repeat(64);
        let plain = json!({"papers":[{"id":id,"kind":"plain"}]});
        let encrypted = json!({"papers":[{"id":id,"kind":"encrypted"}]});
        let batch = || {
            serde_json::from_value(json!({
            "paperId":id,"contentKey":content_key,"chunks":[{
                "chunkId":format!("{id}:0"),"page":1,"title":"public", "childText":"xqz", "parentText":"xqz parent"
            }]
        })).unwrap()
        };
        let populate = async |connection: &RBatis| {
            save_chunks(connection, batch()).await.unwrap();
            save_cache(
                connection,
                VectorCache {
                    key: CacheKey {
                        paper_id: id.clone(),
                        model_key: "b".repeat(64),
                        content_key: content_key.clone(),
                    },
                    vectors: vec![vec![1.0, 0.0]],
                },
            )
                .await
                .unwrap();
        };
        let cache_rows = async |connection: &RBatis| -> (i64, i64, i64, i64) {
            let count = async |sql| sql::scalar::<i64>(connection, sql, vec![]).await.unwrap();
            (
                count("SELECT count(*) FROM knowledge_chunks").await,
                count("SELECT count(*) FROM knowledge_chunks_fts WHERE knowledge_chunks_fts MATCH 'xqz'").await,
                count("SELECT count(*) FROM knowledge_chunks_fts_data WHERE instr(block, CAST('xqz' AS BLOB)) > 0").await,
                count("SELECT count(*) FROM knowledge_vector_cache").await,
            )
        };
        write_snapshot(&connection, 0, plain.clone(), vec![blob(&id, Some(b"PDF"))])
            .await
            .unwrap();
        populate(&connection).await;
        assert_eq!(cache_rows(&connection).await, (1, 1, 1, 1));

        // Force the last index write to fail, after the file, state and vector
        // writes have been issued. The existing plaintext remains accessible.
        sql::script(
            &connection,
            "CREATE TRIGGER reject_chunk_delete BEFORE DELETE ON knowledge_chunks
          BEGIN SELECT RAISE(ABORT, 'fixture deletion failure'); END;",
        )
            .await
            .unwrap();
        assert!(write_snapshot(
            &connection,
            1,
            encrypted.clone(),
            vec![blob(&id, Some(b"CIPHER"))]
        )
            .await
            .is_err());
        assert_eq!(read_snapshot(&connection).await.unwrap().revision, 1);
        assert_eq!(
            read_snapshot(&connection).await.unwrap().data,
            Some(plain.clone())
        );
        assert_eq!(read_file(&connection, &id).await.unwrap(), b"PDF");
        assert_eq!(cache_rows(&connection).await, (1, 1, 1, 1));
        sql::script(&connection, "DROP TRIGGER reject_chunk_delete")
            .await
            .unwrap();

        write_snapshot(&connection, 1, encrypted, vec![blob(&id, Some(b"CIPHER"))])
            .await
            .unwrap();
        assert_eq!(cache_rows(&connection).await, (0, 0, 0, 0));
        assert!(matches!(
            save_chunks(&connection, batch()).await,
            Err(KnowledgeError::Locked)
        ));
        assert_eq!(cache_rows(&connection).await, (0, 0, 0, 0));

        write_snapshot(&connection, 2, plain.clone(), vec![])
            .await
            .unwrap();
        populate(&connection).await;
        let excluded =
            json!({"papers":[{"id":id,"kind":"plain","paper":{"knowledgeExcluded":true}}]});
        write_snapshot(&connection, 3, excluded, vec![])
            .await
            .unwrap();
        assert_eq!(cache_rows(&connection).await, (0, 0, 0, 0));

        write_snapshot(&connection, 4, plain, vec![]).await.unwrap();
        populate(&connection).await;
        write_snapshot(&connection, 5, json!({"papers":[]}), vec![blob(&id, None)])
            .await
            .unwrap();
        assert_eq!(cache_rows(&connection).await, (0, 0, 0, 0));
    }

    #[tokio::test]
    async fn snapshot_edits_and_encryption_clear_graph_sources_before_a_stale_save_can_publish() {
        use crate::knowledge_hypergraph::{graph_stats, save_graph};
        use crate::knowledge_vectors::{save_chunks, KnowledgeError};
        let connection = test_connection().await;
        let id = "a".repeat(64);
        let chunk_id = format!("{id}:0");
        let fingerprint = "b".repeat(64);
        let snapshot = |text: &str, page: usize| {
            json!({"papers":[{"id":id,"kind":"plain","paper":{
                "fileName":"draft.pdf","lastPage":page,"metadata":{"title":"Research"},"pages":[{"page":1,"text":text}]
            }}]})
        };
        let graph_batch = || {
            json!({"paperId":id,"contentKey":fingerprint,"modelKey":"c".repeat(64),"status":"ready",
            "entities":[{"name":"concept","entityType":"concept","description":"scoped description"},
                        {"name":"method","entityType":"method","description":""}],
            "hyperedges":[{"page":1,"chunkId":chunk_id,"summary":"only old evidence","edgeKind":"binary","weight":0.5,
                          "members":[{"entity":"concept","role":"source"},{"entity":"method","role":"target"}]}]})
        };
        let save_source = async |db: &RBatis| {
            save_chunks(db, serde_json::from_value(json!({"paperId":id,"contentKey":fingerprint,"chunks":[{
                "chunkId":chunk_id,"page":1,"title":"Research","childText":"Research","parentText":"Research"}]
            })).unwrap()).await.unwrap();
        };
        let save_indexes = async |db: &RBatis| {
            save_source(db).await;
            save_graph(db, serde_json::from_value(graph_batch()).unwrap())
                .await
                .unwrap();
        };

        write_snapshot(&connection, 0, snapshot("Old source text", 1), vec![])
            .await
            .unwrap();
        // The first extraction can be running even before any kg_paper_status
        // row exists. Its previously stored source chunks become invalid too.
        save_source(&connection).await;
        write_snapshot(
            &connection,
            1,
            snapshot("Edited before first build", 1),
            vec![],
        )
            .await
            .unwrap();
        assert!(matches!(
            save_graph(&connection, serde_json::from_value(graph_batch()).unwrap()).await,
            Err(KnowledgeError::Invalid)
        ));
        save_indexes(&connection).await;
        write_snapshot(
            &connection,
            2,
            snapshot("Edited before first build", 2),
            vec![],
        )
            .await
            .unwrap();
        let total = async |db: &RBatis| {
            sql::scalar::<usize>(db, "SELECT count(*) FROM kg_hyperedges", vec![])
                .await
                .unwrap()
        };
        assert_eq!(total(&connection).await, 1);
        write_snapshot(&connection, 3, snapshot("New source text", 1), vec![])
            .await
            .unwrap();
        assert_eq!(total(&connection).await, 0);
        assert!(matches!(
            save_graph(&connection, serde_json::from_value(graph_batch()).unwrap()).await,
            Err(KnowledgeError::Invalid)
        ));
        save_indexes(&connection).await;
        write_snapshot(
            &connection,
            4,
            json!({"papers":[{"id":id,"kind":"encrypted"}]}),
            vec![],
        )
            .await
            .unwrap();
        assert_eq!(total(&connection).await, 0);
        let stats = serde_json::to_value(graph_stats(&connection, None).await.unwrap()).unwrap();
        assert_eq!(stats["entityCount"], 0);
        assert!(matches!(
            save_graph(&connection, serde_json::from_value(graph_batch()).unwrap()).await,
            Err(KnowledgeError::Locked)
        ));
    }

    fn blob(id: &str, bytes: Option<&[u8]>) -> LibraryBlobMutation {
        LibraryBlobMutation {
            id: id.to_string(),
            bytes: bytes.map(Vec::from),
        }
    }

    fn binary_frame(manifest: Value, payload: &[u8]) -> tauri::ipc::InvokeBody {
        let manifest = serde_json::to_vec(&manifest).unwrap();
        let mut frame = b"SRL1".to_vec();
        frame.extend_from_slice(&(manifest.len() as u32).to_be_bytes());
        frame.extend_from_slice(&manifest);
        frame.extend_from_slice(payload);
        tauri::ipc::InvokeBody::Raw(frame)
    }

    async fn write_binary_frame(
        connection: &RBatis,
        frame: tauri::ipc::InvokeBody,
    ) -> Result<u64, LibraryStorageError> {
        let parsed = parse_binary_request(&frame)?;
        write_snapshot(
            connection,
            parsed.expected_revision,
            parsed.data,
            parsed.blobs,
        )
            .await
    }

    fn assert_invalid_binary(frame: tauri::ipc::InvokeBody) {
        match parse_binary_request(&frame) {
            Err(LibraryStorageError::InvalidInput(message)) => {
                assert!(!message.contains("PRIVATE-CONTENT"));
            }
            _ => panic!("invalid binary frame must be rejected without exposing its contents"),
        }
    }

    #[tokio::test]
    async fn binary_frame_writes_chinese_metadata_deletes_and_preserves_empty_files() {
        let connection = test_connection().await;
        write_snapshot(
            &connection,
            0,
            json!({"title": "old"}),
            vec![blob("remove", Some(b"old"))],
        )
            .await
            .unwrap();
        let data =
            json!({"title": "认知神经科学论文 🧠", "encrypted": {"iv": "abc", "data": "opaque"}});
        let frame = binary_frame(
            json!({
                "expectedRevision": 1,
                "data": data,
                "blobs": [
                    {"id": "remove", "byteLength": null},
                    {"id": "empty", "byteLength": 0},
                    {"id": "paper", "byteLength": 5},
                    {"id": "cipher", "byteLength": 3}
                ]
            }),
            &[37, 80, 68, 70, 45, 0, 128, 255],
        );
        assert_eq!(write_binary_frame(&connection, frame).await.unwrap(), 2);
        assert_eq!(read_snapshot(&connection).await.unwrap().data, Some(data));
        assert!(matches!(
            read_file(&connection, "remove").await,
            Err(LibraryStorageError::MissingFile)
        ));
        assert_eq!(
            read_file(&connection, "empty").await.unwrap(),
            Vec::<u8>::new()
        );
        assert_eq!(read_file(&connection, "paper").await.unwrap(), b"%PDF-");
        assert_eq!(
            read_file(&connection, "cipher").await.unwrap(),
            vec![0, 128, 255]
        );
    }

    #[tokio::test]
    async fn binary_frame_preserves_cas_conflicts_and_atomic_rollback() {
        let connection = test_connection().await;
        write_snapshot(
            &connection,
            0,
            json!({"title": "keep"}),
            vec![blob("keep", Some(b"original"))],
        )
            .await
            .unwrap();
        let stale = binary_frame(
            json!({
                "expectedRevision": 0, "data": {"title": "stale"},
                "blobs": [{"id": "keep", "byteLength": null}]
            }),
            &[],
        );
        assert!(matches!(
            write_binary_frame(&connection, stale).await,
            Err(LibraryStorageError::Conflict {
                expected: 0,
                current: 1
            })
        ));
        sql::script(
            &connection,
            "CREATE TRIGGER fail_binary_file BEFORE INSERT ON research_library_files
             WHEN NEW.id = 'fail' BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;",
        )
            .await
            .unwrap();
        let failed = binary_frame(
            json!({
                "expectedRevision": 1, "data": {"title": "discard"},
                "blobs": [
                    {"id": "keep", "byteLength": null},
                    {"id": "new", "byteLength": 2},
                    {"id": "fail", "byteLength": 1}
                ]
            }),
            &[1, 2, 3],
        );
        assert!(matches!(
            write_binary_frame(&connection, failed).await,
            Err(LibraryStorageError::Rbatis(_))
        ));
        assert_eq!(read_file(&connection, "keep").await.unwrap(), b"original");
        assert!(matches!(
            read_file(&connection, "new").await,
            Err(LibraryStorageError::MissingFile)
        ));
        assert_eq!(
            read_snapshot(&connection).await.unwrap(),
            LibraryStorageSnapshot {
                revision: 1,
                data: Some(json!({"title": "keep"}))
            }
        );
    }

    #[test]
    fn binary_parser_rejects_json_bodies_bad_headers_and_invalid_utf8() {
        assert_invalid_binary(tauri::ipc::InvokeBody::Json(
            json!({"data": "PRIVATE-CONTENT", "bytes": [83, 82, 76, 49]}),
        ));
        let tauri::ipc::InvokeBody::Raw(valid_bytes) =
            binary_frame(json!({"expectedRevision": 0, "data": {}, "blobs": []}), &[])
        else {
            unreachable!();
        };
        assert_invalid_binary(tauri::ipc::InvokeBody::Json(
            serde_json::to_value(valid_bytes).unwrap(),
        ));
        for bytes in [
            b"".as_slice(),
            b"SRL1",
            b"SRL1\0\0\0",
            b"BAD1\0\0\0\0",
            b"SRL2\0\0\0\0",
            b"SRL1\0\0\0\0",
            b"SRL1\0\0\0\x01\xff",
        ] {
            assert_invalid_binary(tauri::ipc::InvokeBody::Raw(bytes.to_vec()));
        }
        let mut too_large = b"SRL1".to_vec();
        too_large.extend_from_slice(&((MAX_MANIFEST_BYTES + 1) as u32).to_be_bytes());
        assert_invalid_binary(tauri::ipc::InvokeBody::Raw(too_large));
        let mut overflowing_length = b"SRL1".to_vec();
        overflowing_length.extend_from_slice(&u32::MAX.to_be_bytes());
        assert_invalid_binary(tauri::ipc::InvokeBody::Raw(overflowing_length));
        assert_invalid_binary(tauri::ipc::InvokeBody::Raw(b"SRL1\0\0\0\x20{}".to_vec()));
    }

    #[test]
    fn binary_parser_requires_exact_payload_lengths_and_required_descriptor_fields() {
        let manifest = json!({"expectedRevision": 0, "data": {"title": "PRIVATE-CONTENT"}, "blobs": [{"id": "paper", "byteLength": 2}]});
        assert_invalid_binary(binary_frame(manifest.clone(), &[1]));
        assert_invalid_binary(binary_frame(manifest, &[1, 2, 3]));
        assert_invalid_binary(binary_frame(
            json!({"expectedRevision": 0, "data": {}, "blobs": []}),
            &[0],
        ));
        for descriptor in [
            json!({"id": "paper"}),
            json!({"id": "paper", "byteLength": -1}),
            json!({"id": "paper", "byteLength": 1.5}),
            json!({"id": "paper", "byteLength": "2"}),
            json!({"id": "paper", "byteLength": null, "bytes": [1]}),
        ] {
            assert_invalid_binary(binary_frame(
                json!({"expectedRevision": 0, "data": {}, "blobs": [descriptor]}),
                &[],
            ));
        }
    }

    #[test]
    fn binary_parser_rejects_invalid_ids_duplicates_and_size_limits_before_copying_payloads() {
        let manifests = [
            json!({"expectedRevision": 0, "data": {}, "blobs": [{"id": "../PRIVATE-CONTENT", "byteLength": null}]}),
            json!({"expectedRevision": 0, "data": {}, "blobs": [{"id": "same", "byteLength": null}, {"id": "same", "byteLength": 0}]}),
            json!({"expectedRevision": 0, "data": {}, "blobs": [{"id": "large", "byteLength": MAX_FILE_BYTES + 1}]}),
            json!({"expectedRevision": 0, "data": {}, "blobs": [{"id": "overflow", "byteLength": u64::MAX}]}),
            json!({"expectedRevision": 0, "data": {}, "blobs": (0..3).map(|index| json!({"id": format!("file-{index}"), "byteLength": MAX_FILE_BYTES})).collect::<Vec<_>>()}),
            json!({"expectedRevision": 0, "data": {}, "blobs": (0..=MAX_BATCH_FILES).map(|index| json!({"id": format!("file-{index}"), "byteLength": null})).collect::<Vec<_>>()}),
            json!({"expectedRevision": MAX_REVISION, "data": {}, "blobs": []}),
        ];
        for manifest in manifests {
            assert_invalid_binary(binary_frame(manifest, &[]));
        }
    }

    #[test]
    fn binary_parser_checks_declared_limits_before_requiring_large_payloads() {
        let cases = [
            (
                json!([{"id": "large", "byteLength": MAX_FILE_BYTES + 1}]),
                "an imported file exceeds 256 MiB",
            ),
            (
                json!((0..3)
                    .map(
                        |index| json!({"id": format!("file-{index}"), "byteLength": MAX_FILE_BYTES})
                    )
                    .collect::<Vec<_>>()),
                "the imported files in one save exceed 512 MiB",
            ),
            (
                json!((0..=MAX_BATCH_FILES)
                    .map(|index| json!({"id": format!("file-{index}"), "byteLength": null}))
                    .collect::<Vec<_>>()),
                "binary library revision or file count exceeds the supported range",
            ),
        ];
        for (blobs, expected) in cases {
            let frame = binary_frame(
                json!({"expectedRevision": 0, "data": {}, "blobs": blobs}),
                &[],
            );
            match parse_binary_request(&frame) {
                Err(LibraryStorageError::InvalidInput(message)) => assert_eq!(message, expected),
                _ => {
                    panic!("declared limits must be validated before reading or copying file bytes")
                }
            }
        }
    }

    #[tokio::test]
    async fn saves_reads_replaces_and_deletes_payloads_without_interpreting_them() {
        let connection = test_connection().await;
        assert_eq!(
            read_snapshot(&connection).await.expect("empty snapshot"),
            LibraryStorageSnapshot {
                revision: 0,
                data: None
            }
        );
        let data = json!({"version": 1, "papers": ["sha256:abc"]});
        assert_eq!(
            write_snapshot(
                &connection,
                0,
                data.clone(),
                vec![blob("sha256:abc", Some(b"%PDF-1.7\nbody"))]
            )
                .await
                .expect("save"),
            1
        );
        assert_eq!(
            read_snapshot(&connection)
                .await
                .expect("saved snapshot")
                .data,
            Some(data)
        );
        assert_eq!(
            read_file(&connection, "sha256:abc")
                .await
                .expect("stored file"),
            b"%PDF-1.7\nbody"
        );
        let encrypted_bytes = [0, 255, 2, 128, 42];
        write_snapshot(
            &connection,
            1,
            json!({"encrypted": true}),
            vec![blob("sha256:abc", Some(&encrypted_bytes))],
        )
            .await
            .expect("replace with encrypted payload");
        assert_eq!(
            read_file(&connection, "sha256:abc")
                .await
                .expect("opaque payload"),
            encrypted_bytes
        );
        write_snapshot(
            &connection,
            2,
            json!({"papers": []}),
            vec![blob("sha256:abc", None)],
        )
            .await
            .expect("delete");
        assert!(matches!(
            read_file(&connection, "sha256:abc").await,
            Err(LibraryStorageError::MissingFile)
        ));
    }

    #[tokio::test]
    async fn enables_secure_delete_for_each_save() {
        let connection = test_connection().await;
        for revision in 0..2 {
            sql::script(&connection, "PRAGMA secure_delete = OFF")
                .await
                .unwrap();
            write_snapshot(
                &connection,
                revision,
                json!({"revision": revision}),
                vec![blob(
                    "paper",
                    if revision == 0 {
                        Some(b"private")
                    } else {
                        None
                    },
                )],
            )
                .await
                .expect("save with secure deletion enabled");
            let secure_delete: i64 = sql::scalar(&connection, "PRAGMA secure_delete", vec![])
                .await
                .unwrap();
            assert_eq!(secure_delete, 1);
        }
        assert!(matches!(
            read_file(&connection, "paper").await,
            Err(LibraryStorageError::MissingFile)
        ));
    }

    #[tokio::test]
    async fn encrypting_a_paper_checkpoints_older_plaintext_pages() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory =
            std::env::temp_dir().join(format!("smartreader-wal-{}-{stamp}", std::process::id()));
        let path = directory.join("library.sqlite3");
        let connection = open_database(&path).await.unwrap();
        let id = "e".repeat(64);
        let plaintext = b"SMARTREADER-WAL-BINARY-PLAINTEXT";
        write_snapshot(
            &connection,
            0,
            json!({"papers":[{"id":id,"kind":"plain","paper":{"fileName":"paper.pdf"}}]}),
            vec![blob(&id, Some(plaintext))],
        )
            .await
            .unwrap();
        sql::one(&connection, "PRAGMA wal_checkpoint(TRUNCATE)", vec![])
            .await
            .unwrap();
        let contains_plaintext = |bytes: &[u8]| {
            bytes
                .windows(plaintext.len())
                .any(|window| window == plaintext)
        };
        assert!(contains_plaintext(&std::fs::read(&path).unwrap()));

        let ciphertext = &[0, 128, 255];
        assert_eq!(
            write_snapshot(
                &connection,
                1,
                json!({"papers":[{"id":id,"kind":"encrypted"}]}),
                vec![blob(&id, Some(ciphertext))],
            )
                .await
                .unwrap(),
            2
        );
        let wal = path.with_extension("sqlite3-wal");
        assert_eq!(std::fs::metadata(wal).unwrap().len(), 0);
        assert!(!contains_plaintext(&std::fs::read(&path).unwrap()));
        assert_eq!(read_file(&connection, &id).await.unwrap(), ciphertext);
        drop(connection);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn binary_snapshot_reads_preserve_sql_null_and_json_null() {
        let connection = test_connection().await;
        assert_eq!(read_snapshot(&connection).await.unwrap().data, None);
        write_snapshot(&connection, 0, Value::Null, vec![])
            .await
            .unwrap();
        assert_eq!(
            read_snapshot(&connection).await.unwrap(),
            LibraryStorageSnapshot {
                revision: 1,
                data: Some(Value::Null)
            }
        );
    }

    #[tokio::test]
    async fn rejects_stale_writes_without_overwriting_state_or_files() {
        let connection = test_connection().await;
        let first = json!({"title": "manual edit"});
        write_snapshot(
            &connection,
            0,
            first.clone(),
            vec![blob("paper", Some(b"original"))],
        )
            .await
            .expect("first save");
        let error = write_snapshot(
            &connection,
            0,
            json!({"title": "stale edit"}),
            vec![blob("paper", None), blob("stale", Some(b"stale"))],
        )
            .await
            .expect_err("conflict");
        assert!(matches!(
            error,
            LibraryStorageError::Conflict {
                expected: 0,
                current: 1
            }
        ));
        assert_eq!(read_file(&connection, "paper").await.unwrap(), b"original");
        assert!(matches!(
            read_file(&connection, "stale").await,
            Err(LibraryStorageError::MissingFile)
        ));
        assert_eq!(
            read_snapshot(&connection).await.unwrap(),
            LibraryStorageSnapshot {
                revision: 1,
                data: Some(first)
            }
        );
    }

    #[tokio::test]
    async fn rolls_back_earlier_file_changes_when_a_later_write_fails() {
        let connection = test_connection().await;
        write_snapshot(
            &connection,
            0,
            json!({"title": "original"}),
            vec![blob("original", Some(b"keep"))],
        )
            .await
            .unwrap();
        sql::script(
            &connection,
            "CREATE TRIGGER reject_failed_file BEFORE INSERT ON research_library_files
                 WHEN NEW.id = 'failed' BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END;",
        )
            .await
            .unwrap();
        let error = write_snapshot(
            &connection,
            1,
            json!({"title": "must not persist"}),
            vec![
                blob("original", None),
                blob("added", Some(b"discard")),
                blob("failed", Some(b"failure")),
            ],
        )
            .await
            .expect_err("transaction fails");
        assert!(matches!(error, LibraryStorageError::Rbatis(_)));
        assert_eq!(read_file(&connection, "original").await.unwrap(), b"keep");
        assert!(matches!(
            read_file(&connection, "added").await,
            Err(LibraryStorageError::MissingFile)
        ));
        assert_eq!(read_snapshot(&connection).await.unwrap().revision, 1);
        assert_eq!(
            read_snapshot(&connection).await.unwrap().data,
            Some(json!({"title": "original"}))
        );
        sql::script(&connection, "DROP TRIGGER reject_failed_file")
            .await
            .unwrap();
        assert_eq!(
            write_snapshot(&connection, 1, json!({"recovered": true}), vec![])
                .await
                .unwrap(),
            2
        );
    }

    #[tokio::test]
    async fn rolls_back_files_when_the_state_write_fails() {
        let connection = test_connection().await;
        sql::script(
            &connection,
            "CREATE TRIGGER reject_state BEFORE UPDATE ON research_library_state
                 BEGIN SELECT RAISE(ABORT, 'simulated state error'); END;",
        )
            .await
            .unwrap();
        assert!(write_snapshot(
            &connection,
            0,
            json!({"papers": ["paper"]}),
            vec![blob("paper", Some(b"discard"))],
        )
            .await
            .is_err());
        assert!(matches!(
            read_file(&connection, "paper").await,
            Err(LibraryStorageError::MissingFile)
        ));
        assert_eq!(read_snapshot(&connection).await.unwrap().revision, 0);
    }

    #[tokio::test]
    async fn rejects_path_keys_duplicate_mutations_and_unsafe_revisions() {
        let connection = test_connection().await;
        for id in ["", "../paper", "/paper.pdf", "C:\\paper", "paper\n", "a..b"] {
            assert!(matches!(
                read_file(&connection, id).await,
                Err(LibraryStorageError::InvalidInput(_))
            ));
            assert!(
                write_snapshot(&connection, 0, json!({}), vec![blob(id, Some(b"bytes"))])
                    .await
                    .is_err()
            );
        }
        assert!(validate_id(&"a".repeat(MAX_ID_BYTES + 1)).is_err());
        assert!(write_snapshot(
            &connection,
            0,
            json!({}),
            vec![blob("paper", Some(b"bytes")), blob("paper", None)]
        )
            .await
            .is_err());
        assert!(write_snapshot(&connection, MAX_REVISION, json!({}), vec![])
            .await
            .is_err());
        assert!(write_snapshot(
            &connection,
            0,
            json!({}),
            (0..=MAX_BATCH_FILES)
                .map(|index| blob(&format!("file-{index}"), None))
                .collect()
        )
            .await
            .is_err());
        assert_eq!(read_snapshot(&connection).await.unwrap().revision, 0);
    }

    #[tokio::test]
    async fn upgrades_existing_library_without_changing_legacy_records() {
        let connection = open_memory().await;
        // Start with the previously released schema, then migrate in the same
        // way as an installed app. Older migrations remain immutable.
        let migrations = [
            ("001_init", include_str!("migrations/001_init.sql")),
            (
                "002_reader_core_completion",
                include_str!("migrations/002_reader_core_completion.sql"),
            ),
            (
                "003_workbench_stabilization",
                include_str!("migrations/003_workbench_stabilization.sql"),
            ),
            (
                "004_tag_activity_log",
                include_str!("migrations/004_tag_activity_log.sql"),
            ),
            (
                "005_recent_file_management",
                include_str!("migrations/005_recent_file_management.sql"),
            ),
            (
                "006_bookmark_management",
                include_str!("migrations/006_bookmark_management.sql"),
            ),
        ];
        sql::script(
            &connection,
            "CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
        )
            .await
            .unwrap();
        for (version, sql) in migrations {
            sql::script(&connection, sql).await.unwrap();
            connection
                .exec(
                    "INSERT INTO schema_migrations VALUES (?1, '2026-10-10')",
                    sql_params![version],
                )
                .await
                .unwrap();
        }
        sql::script(&connection, "INSERT INTO documents (document_key, display_name, last_opened_at, favorite)
                 VALUES ('desktop:/original.pdf', 'Original.pdf', '2026-10-10', 1);
                 INSERT INTO preferences VALUES ('reader_preferences', '{\"theme\":\"sepia\"}', '2026-10-10');").await
            .unwrap();
        apply_migrations(&connection)
            .await
            .expect("upgrade succeeds");
        apply_migrations(&connection)
            .await
            .expect("second launch preserves migration state");
        let row = sql::one(
            &connection,
            "SELECT display_name, favorite FROM documents WHERE document_key = 'desktop:/original.pdf'",
            vec![],
        ).await.unwrap();
        let original: (String, i64) = (row.get(0).unwrap(), row.get(1).unwrap());
        assert_eq!(original, ("Original.pdf".to_string(), 1));
        let preferences: String = sql::scalar(
            &connection,
            "SELECT CAST(value_json AS BLOB) FROM preferences WHERE key = 'reader_preferences'",
            vec![],
        )
            .await
            .unwrap();
        assert_eq!(preferences, "{\"theme\":\"sepia\"}");
        assert_eq!(read_snapshot(&connection).await.unwrap().revision, 0);
        let migration_count: i64 = sql::scalar(
            &connection,
            "SELECT COUNT(*) FROM schema_migrations WHERE version = '007_research_library'",
            vec![],
        )
            .await
            .unwrap();
        assert_eq!(migration_count, 1);
    }
}

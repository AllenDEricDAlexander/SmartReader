//! Native path including SQLite and the Tokio handoff. No network or IPC.
use super::*;
use std::time::Instant;

fn vectors(count: usize, dim: usize) -> Vec<Vec<f32>> {
    let mut seed = 20261222_u64;
    (0..count)
        .map(|_| {
            (0..dim)
                .map(|_| {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    (seed >> 40) as f32 / (1 << 23) as f32 - 1.0
                })
                .collect()
        })
        .collect()
}

#[tokio::test]
#[ignore = "release benchmark for cold load, warm queries and session construction"]
async fn benchmark_hnsw_sqlite() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("bench.sqlite");
    let db = crate::db::open_database(&path).await.unwrap();
    let paper = "a".repeat(64);
    let model = "b".repeat(64);
    let data = serde_json::json!({"papers":[{"id":paper,"kind":"plain"}]});
    db.exec(
        "UPDATE research_library_state SET data_json=?1",
        sql_params![data.to_string()],
    )
    .await
    .unwrap();
    let dim = 1024;
    let count = 4096;
    let data = vectors(count, dim);
    let queries: Vec<_> = (0..50).map(|n| data[n * 71].clone()).collect();
    let scope = |q: usize| VectorScope {
        query: queries[q].clone(),
        limit: 40,
        model_key: model.clone(),
        paper_ids: vec![paper.clone()],
        entries: vec![],
    };
    let mut indexes = Mutex::new(IndexCache::default());
    let start = Instant::now();
    build_and_save(
        &db,
        &indexes,
        VectorCache {
            key: CacheKey {
                paper_id: paper.clone(),
                model_key: model.clone(),
                content_key: "c".repeat(64),
            },
            vectors: data,
        },
    )
    .await
    .unwrap();
    let build = start.elapsed();
    let start = Instant::now();
    let fresh = search_scope(indexes.get_mut(), &db, scope(0))
        .await
        .unwrap();
    let after_save = start.elapsed();
    assert_eq!(fresh[0].id, format!("{paper}:0"));
    drop(indexes);
    drop(db);
    let db = crate::db::open_database(&path).await.unwrap();
    let mut cache = IndexCache::default();
    let start = Instant::now();
    let first = search_scope(&mut cache, &db, scope(0)).await.unwrap();
    let cold = start.elapsed();
    assert_eq!(first[0].id, format!("{paper}:0"));

    let mut times = Vec::new();
    for n in 0..queries.len() {
        let start = Instant::now();
        let hits = search_scope(&mut cache, &db, scope(n)).await.unwrap();
        times.push(start.elapsed());
        assert_eq!(hits[0].id, format!("{paper}:{}", n * 71));
    }
    times.sort();
    eprintln!("SQLite N={count} D={dim} save={build:?} after_save={after_save:?} first_after_reopen={cold:?} warm_p50={:?} warm_p95={:?}",
              times[times.len()/2], times[times.len()*95/100]);

    let mut session = scope(0);
    session.paper_ids.clear();
    session.entries = vectors(512, dim)
        .into_iter()
        .enumerate()
        .map(|(i, vector)| VectorEntry {
            id: format!("unlocked:{i}"),
            vector,
        })
        .collect();
    let start = Instant::now();
    let hits = search_scope(&mut cache, &db, session).await.unwrap();
    eprintln!(
        "Session N=512 D={dim} build_and_search={:?}",
        start.elapsed()
    );
    assert_eq!(hits[0].id, "unlocked:0");
}

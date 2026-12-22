use super::*;
use std::time::Instant;

struct Rng(u64);

impl Rng {
    fn value(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / (1 << 23) as f32 - 1.0
    }
}

fn corpus(count: usize, dim: usize) -> Vectors {
    let mut rng = Rng(0x7389abcde);
    Vectors::new((0..count * dim).map(|_| rng.value()).collect(), dim).unwrap()
}

#[test]
fn persists_levels_and_rejects_damaged_or_incompatible_topology() {
    let graph = Hnsw::build(corpus(240, 11));
    assert!(graph.top() > 0);
    let encoded = graph.encode();
    assert!(encoded.len() <= Hnsw::max_encoded_len(240));
    let restored = Hnsw::restore(corpus(240, 11), &encoded).ok().unwrap();
    assert_eq!(restored.entry, graph.entry);
    assert_eq!(restored.links, graph.links);
    for i in [0, 7, 10, 48, encoded.len() - 1] {
        assert!(Hnsw::decode(&encoded[..i], 240).is_none());
    }
    for i in [0, 8, 10] {
        let mut damaged = encoded.clone();
        damaged[i] = 255;
        assert!(Hnsw::decode(&damaged, 240).is_none());
    }
    assert!(Hnsw::decode(&encoded, 239).is_none());
    assert!(Hnsw::decode(&encoded, 241).is_none());
}

#[test]
fn duplicates_do_not_disconnect_the_base_layer_or_break_ties() {
    let graph = Hnsw::build(Vectors::new(vec![1.0; 256], 1).unwrap());
    assert!(Hnsw::decode(&graph.encode(), 256).is_some());
    assert_eq!(
        graph.search(&[1.0], 40),
        (0..40).map(|id| (id, 1.0)).collect::<Vec<_>>()
    );
    let mut visited = Visited::new(256);
    let start = graph.descend(&[1.0], 0);
    assert_eq!(
        graph
            .search_layer(&[1.0], start, 0, Expansion::Query(256), &mut visited)
            .len(),
        256
    );
}

fn measure(count: usize, dim: usize, queries: usize) {
    let ef = search_width(count, dim);
    let start = Instant::now();
    let graph = Hnsw::build(corpus(count, dim));
    let build = start.elapsed();
    let mut rng = Rng(0xbadb00d);
    let mut hits = [0; 3];
    let mut times = Vec::new();
    let mut visits = 0;
    for _ in 0..queries {
        let mut q: Vec<_> = (0..dim).map(|_| rng.value()).collect();
        assert!(normalize(&mut q));
        let start = Instant::now();
        let got = graph.search(&q, 64);
        times.push(start.elapsed());
        assert_eq!(got.len(), 64);
        let mut visited = Visited::new(count);
        graph.search_layer(
            &q,
            graph.descend(&q, 0),
            0,
            Expansion::Query(ef),
            &mut visited,
        );
        visits += visited.marks.iter().filter(|&&m| m != 0).count();

        // An exhaustive oracle lives only in tests.
        let mut oracle: Vec<_> = (0..count)
            .map(|i| graph.vectors.score(&q, i as Id))
            .collect();
        oracle.sort_unstable_by(|a, b| b.cmp(a));
        for (i, k) in [10, 40, 64].into_iter().enumerate() {
            hits[i] += got[..k]
                .iter()
                .filter(|(id, _)| oracle[..k].iter().any(|n| usize::from(n.id) == *id))
                .count();
        }
    }
    let recall = [10, 40, 64]
        .into_iter()
        .enumerate()
        .map(|(i, k)| hits[i] as f64 / (queries * k) as f64)
        .collect::<Vec<_>>();
    times.sort();
    eprintln!("N={count} D={dim} ef={ef} build={build:?} memory={} graph={} visited={} p50={:?} p95={:?} recall@10/40/64={recall:?}",
        graph.memory_bytes(), graph.encode().len(), visits / queries, times[queries/2], times[queries*95/100]);
    assert!(visits < count * queries);
    assert!(recall[0] >= 0.95 && recall[1] >= 0.95);
}

#[test]
fn navigates_multiple_layers_with_high_recall() {
    measure(1024, 24, 12);
}

#[test]
#[ignore = "run with --release to measure construction, query latency and recall"]
fn benchmark_hnsw() {
    measure(5000, 64, 100);
    measure(20_000, 64, 40);
    measure(15_000, 256, 40);
    measure(4096, 1024, 50);
    measure(8192, 1024, 40);
}

#[test]
fn crosses_repeated_chunks_to_reach_a_rare_topic() {
    let mut data = [1.0, 0.0].repeat(511);
    data.extend([0.0, 1.0]);
    let graph = Hnsw::build(Vectors::new(data, 2).unwrap());
    assert_eq!(graph.search(&[0.0, 1.0], 40)[0], (511, 1.0));
}

#[test]
fn a_distant_ordinal_link_does_not_suppress_the_nearest_semantic_links() {
    let mut data: Vec<_> = (0..511)
        .flat_map(|i| [1.0, 0.1 * (1.0 - i as f32 / 512.0)])
        .collect();
    data.extend([0.0, 1.0]);
    let graph = Hnsw::build(Vectors::new(data, 2).unwrap());
    assert_eq!(graph.search(&[0.0, 1.0], 40)[0], (511, 1.0));
}

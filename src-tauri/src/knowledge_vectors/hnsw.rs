//! A cosine HNSW partition. Node IDs are the original chunk ordinals, never
//! database rowids. Each paper can be replaced or removed as a unit.
use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;

type Id = u16;
type Layers = Vec<Vec<Id>>;

const M: usize = 16;
const EF_CONSTRUCTION: usize = 160;
const MAX_LEVEL: usize = 8;

// Tune the exploration budget to the partition. Wider embeddings can
// have many weakly separated neighbors. Keep the frontier bounded even at
// the 20,000-chunk limit. See the release recall benchmark for the tradeoff.
fn search_width(count: usize, dim: usize) -> usize {
    let width = match dim {
        ..=64 => 96 + count / 64,
        65..=256 => 96 + count / 20,
        _ => 64 + count / 11,
    };
    width.min(1024)
}

fn degree(level: usize) -> usize {
    if level == 0 {
        2 * M
    } else {
        M
    }
}

// Deterministic SplitMix64 draws make rebuilds independent of insertion timing.
// One extra level per group of log2(M) leading zero bits gives P(L>=l) = M^-l.
fn level_for(id: Id) -> usize {
    let mut x = u64::from(id).wrapping_add(0x9e3779b97f4a7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^= x >> 31;
    ((x.leading_zeros() / M.ilog2()) as usize).min(MAX_LEVEL)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Neighbor {
    score: f32,
    id: Id,
}

impl Eq for Neighbor {}

impl Ord for Neighbor {
    fn cmp(&self, other: &Self) -> Ordering {
        self.score
            .partial_cmp(&other.score)
            .unwrap()
            .then_with(|| other.id.cmp(&self.id))
    }
}

impl PartialOrd for Neighbor {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Normalize once, including for extreme finite f32 inputs. A zero vector has
/// no cosine direction and must never enter a graph or a search heap.
pub(super) fn normalize(values: &mut [f32]) -> bool {
    let norm = values
        .iter()
        .map(|&x| f64::from(x).powi(2))
        .sum::<f64>()
        .sqrt();
    if !norm.is_finite() || norm == 0.0 {
        return false;
    }
    for value in values {
        *value = (f64::from(*value) / norm) as f32;
    }
    true
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    // Independent lanes permit auto-vectorization without fast-math flags.
    let (a, tail_a) = a.as_chunks::<8>();
    let (b, tail_b) = b.as_chunks::<8>();
    let mut lanes = [0.0; 8];
    for (x, y) in a.iter().zip(b) {
        for i in 0..8 {
            lanes[i] += x[i] * y[i];
        }
    }
    let tail: f32 = tail_a.iter().zip(tail_b).map(|(x, y)| x * y).sum();
    (lanes.into_iter().sum::<f32>() + tail).clamp(-1.0, 1.0)
}

pub(super) struct Vectors {
    data: Vec<f32>,
    dim: usize,
}

impl Vectors {
    pub(super) fn new(mut data: Vec<f32>, dim: usize) -> Option<Self> {
        if dim == 0
            || data.is_empty()
            || !data.len().is_multiple_of(dim)
            || data.len() / dim > Id::MAX as usize
            || !data.chunks_exact_mut(dim).all(normalize)
        {
            return None;
        }
        Some(Self { data, dim })
    }

    fn len(&self) -> usize {
        self.data.len() / self.dim
    }

    fn get(&self, id: Id) -> &[f32] {
        let start = usize::from(id) * self.dim;
        &self.data[start..start + self.dim]
    }

    fn score(&self, query: &[f32], id: Id) -> Neighbor {
        Neighbor {
            id,
            score: dot(query, self.get(id)),
        }
    }
}

pub(super) struct Hnsw {
    vectors: Vectors,
    links: Vec<Layers>,
    entry: Id,
}

#[derive(Clone, Copy)]
enum Expansion {
    Insert,
    Query(usize),
}

/// Reuse marks across all layer searches during insertion.
struct Visited {
    marks: Vec<u32>,
    epoch: u32,
}

impl Visited {
    fn new(count: usize) -> Self {
        Self {
            marks: vec![0; count],
            epoch: 0,
        }
    }

    fn visit(&mut self, id: Id) -> bool {
        let mark = &mut self.marks[usize::from(id)];
        if *mark == self.epoch {
            return false;
        }
        *mark = self.epoch;
        true
    }
}

impl Hnsw {
    pub(super) fn build(vectors: Vectors) -> Self {
        let count = vectors.len();
        let mut graph = Self {
            vectors,
            links: Vec::with_capacity(count),
            entry: 0,
        };
        let mut visited = Visited::new(count);
        for id in 0..count {
            graph.insert(id as Id, &mut visited);
        }
        graph
    }

    pub(super) fn shape(&self) -> (usize, usize) {
        (self.vectors.len(), self.vectors.dim)
    }

    fn top(&self) -> usize {
        self.links[usize::from(self.entry)].len() - 1
    }

    fn descend(&self, query: &[f32], to: usize) -> Neighbor {
        let mut best = self.vectors.score(query, self.entry);
        for level in (to + 1..=self.top()).rev() {
            loop {
                let start = best.id;
                for &id in &self.links[usize::from(start)][level] {
                    best = best.max(self.vectors.score(query, id));
                }
                if start == best.id {
                    break;
                }
            }
        }
        best
    }

    /// Best-first expansion. The frontier exposes the best unexplored node,
    /// while the bounded result heap exposes the worst admitted neighbor.
    fn search_layer(
        &self,
        query: &[f32],
        start: Neighbor,
        level: usize,
        expansion: Expansion,
        visited: &mut Visited,
    ) -> Vec<Neighbor> {
        let ef = match expansion {
            Expansion::Insert => EF_CONSTRUCTION,
            Expansion::Query(width) => width,
        };
        visited.epoch += 1;
        visited.visit(start.id);
        let mut frontier = BinaryHeap::from([start]);
        let mut best = BinaryHeap::from([Reverse(start)]);
        while let Some(current) = frontier.pop() {
            if best.len() == ef && current.score < best.peek().unwrap().0.score {
                break;
            }
            for &id in &self.links[usize::from(current.id)][level] {
                if !visited.visit(id) {
                    continue;
                }
                let next = self.vectors.score(query, id);
                let worst = best.peek().unwrap().0;
                if best.len() < ef || next > worst {
                    frontier.push(next);
                    best.push(Reverse(next));
                    if best.len() > ef {
                        best.pop();
                    }
                } else if matches!(expansion, Expansion::Query(_)) && next.score == worst.score {
                    // Tied ordinals decide the final ranking, not reachability.
                    // A repeated passage can bridge to a better match. During
                    // construction keep the candidate set bounded on duplicates.
                    frontier.push(next);
                }
            }
        }
        best.into_sorted_vec().into_iter().map(|x| x.0).collect()
    }

    // Prefer different directions over redundant links within one cluster.
    // Preserve adjacent ordinals at level zero so pruning cannot strand nodes
    // even when many chunks have exactly the same embedding.
    fn select(&self, center: Id, level: usize, sorted: &[Neighbor], capacity: usize) -> Vec<Id> {
        if sorted.len() <= capacity {
            return sorted.iter().map(|n| n.id).collect();
        }
        let mut chosen = Vec::with_capacity(capacity);
        if level == 0 {
            chosen.extend(
                sorted
                    .iter()
                    .filter(|n| n.id.abs_diff(center) == 1)
                    .map(|n| n.id),
            );
        }
        // The sequential edges ensure connectivity only. A distant previous
        // page must not exclude a closer semantic neighbor during pruning.
        let reserved = chosen.len();
        for n in sorted {
            if level == 0 && n.id.abs_diff(center) == 1 {
                continue;
            }
            let v = self.vectors.get(n.id);
            if chosen[reserved..]
                .iter()
                .all(|&id| dot(v, self.vectors.get(id)) <= n.score)
            {
                chosen.push(n.id);
                if chosen.len() == capacity {
                    break;
                }
            }
        }
        chosen
    }

    fn insert(&mut self, id: Id, visited: &mut Visited) {
        let level = level_for(id);
        let mut layers = vec![Vec::new(); level + 1];
        if id != 0 {
            let top = self.top();
            let query = self.vectors.get(id);
            let mut entry = self.descend(query, level);
            for l in (0..=top.min(level)).rev() {
                let mut candidates = self.search_layer(query, entry, l, Expansion::Insert, visited);
                entry = candidates[0];
                if l == 0 && !candidates.iter().any(|n| n.id == id - 1) {
                    candidates.push(self.vectors.score(query, id - 1));
                }
                let selected = self.select(id, l, &candidates, M);
                for &other in &selected {
                    let list = &mut self.links[usize::from(other)][l];
                    list.push(id);
                    if list.len() > degree(l) {
                        let center = self.vectors.get(other);
                        let mut neighbors: Vec<_> = list
                            .iter()
                            .map(|&v| self.vectors.score(center, v))
                            .collect();
                        neighbors.sort_unstable_by(|a, b| b.cmp(a));
                        self.links[usize::from(other)][l] =
                            self.select(other, l, &neighbors, degree(l));
                    }
                }
                layers[l] = selected;
            }
            if level > top {
                self.entry = id;
            }
        }
        self.links.push(layers);
    }

    /// The caller normalizes the query once for all selected partitions.
    pub(super) fn search(&self, query: &[f32], limit: usize) -> Vec<(usize, f32)> {
        debug_assert_eq!(query.len(), self.vectors.dim);
        let entry = self.descend(query, 0);
        let mut visited = Visited::new(self.links.len());
        self.search_layer(
            query,
            entry,
            0,
            Expansion::Query(search_width(self.links.len(), query.len()).max(limit)),
            &mut visited,
        )
        .into_iter()
        .take(limit)
        .map(|n| (usize::from(n.id), n.score))
        .collect()
    }
}

// Only graph topology is serialized. Ordinals, levels and the entry point
// follow deterministically from the vector order and this format version.
const MAGIC: &[u8; 8] = b"SRHNSW01";

impl Hnsw {
    pub(super) fn max_encoded_len(count: usize) -> usize {
        let max_node_bytes =
            1 + degree(0) * size_of::<Id>() + MAX_LEVEL * (1 + degree(1) * size_of::<Id>());
        MAGIC.len() + count * max_node_bytes
    }

    pub(super) fn encode(&self) -> Vec<u8> {
        let mut bytes = MAGIC.to_vec();
        for layers in &self.links {
            for neighbors in layers {
                bytes.push(neighbors.len() as u8);
                for id in neighbors {
                    bytes.extend_from_slice(&id.to_le_bytes());
                }
            }
        }
        bytes
    }

    fn decode(bytes: &[u8], count: usize) -> Option<(Vec<Layers>, Id)> {
        let mut data = bytes.strip_prefix(MAGIC)?;
        let mut entry = 0;
        let mut links = Vec::with_capacity(count);
        for id in 0..count as Id {
            let level = level_for(id);
            if level > level_for(entry) {
                entry = id;
            }
            let mut layers = Vec::with_capacity(level + 1);
            for l in 0..=level {
                let len = usize::from(*data.first()?);
                if len > degree(l) {
                    return None;
                }
                let (ids, rest) = data[1..].split_at_checked(len * 2)?;
                data = rest;
                let mut neighbors = Vec::with_capacity(len);
                for &pair in ids.as_chunks::<2>().0 {
                    let other = Id::from_le_bytes(pair);
                    if other == id
                        || usize::from(other) >= count
                        || level_for(other) < l
                        || neighbors.contains(&other)
                    {
                        return None;
                    }
                    neighbors.push(other);
                }
                if l == 0
                    && ((id > 0 && !neighbors.contains(&(id - 1)))
                        || (usize::from(id) + 1 < count && !neighbors.contains(&(id + 1))))
                {
                    return None;
                }
                layers.push(neighbors);
            }
            links.push(layers);
        }
        data.is_empty().then_some((links, entry))
    }

    pub(super) fn restore(vectors: Vectors, bytes: &[u8]) -> Result<Self, Vectors> {
        match Self::decode(bytes, vectors.len()) {
            Some((links, entry)) => Ok(Self {
                vectors,
                links,
                entry,
            }),
            None => Err(vectors),
        }
    }

    pub(super) fn memory_bytes(&self) -> usize {
        self.vectors.data.capacity() * size_of::<f32>()
            + self.links.capacity() * size_of::<Layers>()
            + self
                .links
                .iter()
                .map(|layers| {
                    layers.capacity() * size_of::<Vec<Id>>()
                        + layers
                            .iter()
                            .map(|ids| ids.capacity() * size_of::<Id>())
                            .sum::<usize>()
                })
                .sum::<usize>()
    }
}

#[cfg(test)]
mod tests;

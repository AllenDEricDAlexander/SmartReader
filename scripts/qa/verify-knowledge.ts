/** Real PDF + TS RAG + Rust HNSW, SQLite Hybrid and Hypergraph retrieval. HTTP fixtures simulate vendors.
 * The Rust test bridge exercises native library functions, not GUI/Tauri IPC.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GlobalWorkerOptions } from 'pdfjs-dist';
import { LibraryService } from '../../src/library/libraryService';
import { createLibraryStorage } from '../../src/library/libraryStorage';
import { AiService } from '../../src/ai/aiService';
import { requestCompletion } from '../../src/ai/openAiClient';
import { requestEmbeddings } from '../../src/ai/embeddingsClient';
import { createKnowledgeStorage } from '../../src/ai/knowledgeStorage';
import { chunkPaper } from '../../src/ai/knowledgeChunks';
import { createKnowledgeVectorStore } from '../../src/ai/knowledgeVectors';
import { createAiTransport } from '../../src/ai/aiTransport';
import { createHypergraphStorage, type HypergraphOverviewPage, type HypergraphPaperBatch, type HypergraphSearchResult, type HypergraphStats } from '../../src/ai/knowledgeHypergraph';
import type { HypergraphExtraction, HypergraphPassage } from '../../src/ai/hypergraphExtractor';

const directory = await mkdtemp(join(tmpdir(), 'smartreader-knowledge-'));
const database = join(directory, 'qa.sqlite');
const portProbe = createServer();
await new Promise<void>((done) => portProbe.listen(0, '127.0.0.1', done));
const address = portProbe.address();
assert(address && typeof address !== 'string');
const port = address.port;
await new Promise<void>((done) => portProbe.close(() => done()));
const nativeUrl = `http://127.0.0.1:${port}`;
let bridgeOutput = '';
const native = spawn('cargo', ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', 'library_storage::tests::native_knowledge_qa_bridge', '--', '--ignored', '--nocapture'], {
  cwd: resolve('.'), detached: process.platform !== 'win32',
  env: { ...process.env, SMARTREADER_KNOWLEDGE_QA_DB: database, SMARTREADER_KNOWLEDGE_QA_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
native.stdout.on('data', (bytes) => { bridgeOutput += bytes.toString(); });
native.stderr.on('data', (bytes) => { bridgeOutput += bytes.toString(); });
const exited = new Promise<number | null>((done) => native.once('exit', done));
const nativeGraphScopes: string[][] = [];
const invoke = async <T>(command: string, args?: Record<string, unknown> | Uint8Array): Promise<T> => {
  if (command === 'search_hypergraph_scope' && args && !(args instanceof Uint8Array)) {
    nativeGraphScopes.push((args.scope as { paperIds: string[] }).paperIds);
  }
  const response = await fetch(nativeUrl, { method: 'POST', signal: AbortSignal.timeout(10_000), body: JSON.stringify({ command, args: args instanceof Uint8Array ? { frame: Array.from(args) } : args ?? {} }) });
  const payload = await response.json() as { data: T; error?: string };
  if (payload.error) throw new Error(payload.error);
  return payload.data;
};

let embeddingInputs = 0;
const documentTexts = new Set<string>();
let embeddingRequests = 0;
let chatRequests = 0;
let graphExtractions = 0;
let sourceTextUploaded = false;
let cloudUploads = 0;
const privateGraphMarker = 'qa-hypergraph-retired-source-marker';

type HnswCacheRow = {
  paperId: string;
  modelKey: string;
  contentKey: string;
  dimension: number;
  chunkCount: number;
  vectors: string;
  graph: string | null;
  digest: string | null;
};
type QaCounts = {
  caches: number;
  hnswIndexes: number;
  hnswMigration: boolean;
  kgMembers: number;
  kgCommunities: number;
};
const hnswRows = () => invoke<HnswCacheRow[]>('_qa_hnsw_indexes');
const qaCounts = () => invoke<QaCounts>('_qa_counts');

async function assertHnswIndexes(paperIds: string[]) {
  const rows = await hnswRows();
  assert.deepEqual(rows.map(({ paperId }) => paperId), [...paperIds].sort());
  for (const row of rows) {
    assert.match(row.graph ?? '', /^5352484E53573031[0-9A-F]+$/, 'published graph must use the native HNSW format');
    assert.match(row.digest ?? '', /^[0-9A-F]{64}$/, 'index digest must occupy 32 bytes');
    assert.equal(row.vectors.length, row.dimension * row.chunkCount * 8, 'original f32 vectors must remain intact');
  }
  const counts = await qaCounts();
  assert.equal(counts.caches, paperIds.length);
  assert.equal(counts.hnswIndexes, paperIds.length);
  return rows;
}

function vectorIdentity({ paperId, modelKey, contentKey, dimension, chunkCount, vectors }: HnswCacheRow) {
  return { paperId, modelKey, contentKey, dimension, chunkCount, vectors };
}

function graphExtractionFixture(paperTitle: string, passages: HypergraphPassage[]): HypergraphExtraction {
  const attention = /attention and memory/i.test(paperTitle);
  assert(attention || /feedback and learning/i.test(paperTitle), 'expected one of the two real QA PDFs');
  const evidence = passages.find(({ page, text }) => page === 2 && (attention
    ? /hippocampal consolidation/i.test(text) : /formative feedback/i.test(text)));
  assert(evidence?.chunkIds.length, 'extraction must receive page 2 text and its real chunk ID');
  const learning: HypergraphExtraction['entities'][number] = {
    name: attention ? 'Learning' : 'LEARNING', entityType: 'concept',
    description: attention ? `Focused recall in the source protocol. ${privateGraphMarker}` : 'Learning supported by feedback.',
  };
  const entities: HypergraphExtraction['entities'] = attention ? [
    learning,
    { name: 'Hippocampal consolidation', entityType: 'concept', description: 'A distinctive term on page 2.' },
    { name: 'Sustained attention', entityType: 'method', description: 'The baseline exercise.' },
  ] : [learning, { name: 'Formative feedback', entityType: 'method', description: 'Feedback used for revising an explanation.' }];
  return {
    entities,
    hyperedges: [{
      page: evidence.page, chunkId: evidence.chunkIds[0],
      summary: attention ? `Three concepts in the attention protocol. ${privateGraphMarker}` : 'Feedback helps learners revise explanations.',
      edgeKind: attention ? 'hyper' : 'binary', weight: 1,
      members: entities.map(({ name }) => ({ entity: name, role: 'participant' })),
    }],
  };
}

const graphStats = (paperIds?: string[]) => invoke<HypergraphStats>('get_hypergraph_stats', { paperIds });
const graphSearch = (paperIds: string[], queryTerms: string[], maxHops: 1 | 2 = 2) => invoke<HypergraphSearchResult>('search_hypergraph_scope', {
  scope: { paperIds, queryTerms, maxHops, entityLimit: 10, hyperedgeLimit: 10 },
});

const collections = new Map<string, Array<{ id: string; vector: number[]; paper_id?: string; paper_fp?: string }>>();
const api = createServer(async (request, response) => {
  try {
    let raw = '';
    for await (const chunk of request) raw += chunk.toString();
    const body = JSON.parse(raw);
    let result: unknown;
    if (request.url?.endsWith('/embeddings')) {
      embeddingRequests += 1;
      assert.equal(request.headers.authorization, 'Bearer qa-only-key');
      assert.equal(body.model, 'qa-embedding');
      assert.equal(body.encoding_format, 'float');
      for (const text of body.input) if (documentTexts.has(text)) embeddingInputs += 1;
      result = { data: body.input.map((text: string, index: number) => ({ index,
        embedding: /hippocampal consolidation|overnight/i.test(text) ? [1, 0] : [0, 1] })) };
    } else if (request.url?.endsWith('/chat/completions')) {
      assert.equal(request.headers.authorization, 'Bearer qa-only-key');
      assert.equal(body.model, 'qa-chat');
      chatRequests += 1;
      const content = body.messages.at(-1)?.content;
      const payload = typeof content === 'string' && content.startsWith('{') ? JSON.parse(content) : undefined;
      let answer = 'Synthetic knowledge answer [S1]';
      if (Array.isArray(payload?.passages)) {
        graphExtractions += 1;
        answer = JSON.stringify(graphExtractionFixture(payload.paperTitle, payload.passages));
      }
      result = { choices: [{ message: { content: answer } }] };
    } else {
      assert.equal(request.headers.authorization, 'Bearer qa-cloud-token');
      if (!request.url?.endsWith('/collections/list')) assert.match(body.collectionName, /^smartreader_knowledge_\d+$/);
      const rows = () => collections.get(body.collectionName) ?? [];
      result = { code: 0, data: {} };
      if (request.url?.endsWith('/collections/list')) result = { code: 0, data: [...collections.keys()] };
      else if (request.url?.endsWith('/collections/describe')) {
        result = collections.has(body.collectionName) ? { code: 0, data: {} } : { code: 100, message: 'collection not found' };
      } else if (request.url?.endsWith('/collections/create')) collections.set(body.collectionName, []);
      else if (request.url?.endsWith('/collections/load')) assert(collections.has(body.collectionName));
      else if (request.url?.endsWith('/entities/insert')) {
        sourceTextUploaded ||= body.data.some((entry: Record<string, unknown>) =>
          Object.keys(entry).some((key) => !['id', 'vector', 'paper_id', 'paper_fp'].includes(key)));
        collections.get(body.collectionName)!.push(...body.data);
        cloudUploads += body.data.length;
      } else if (request.url?.endsWith('/entities/delete')) {
        const [, scope] = /paper_id (?:==|in) (.+)$/.exec(body.filter) ?? [];
        assert(scope, 'cloud deletes must be scoped to papers');
        collections.set(body.collectionName, rows().filter((row) => !scope.includes(row.paper_id!)));
      } else if (request.url?.endsWith('/entities/query')) {
        assert.equal(body.consistencyLevel, 'Strong');
        assert.deepEqual(body.outputFields, ['count(*)']);
        const [, paper] = /paper_id == "([0-9a-f]{64})"/.exec(body.filter) ?? [];
        const [, fingerprint] = /paper_fp == "([0-9a-f]{64})"/.exec(body.filter) ?? [];
        assert(paper && fingerprint);
        result = { code: 0, data: [{ 'count(*)': rows().filter((row) => row.paper_id === paper && row.paper_fp === fingerprint).length }] };
      } else if (request.url?.endsWith('/entities/search')) {
        const scoped = rows().filter((row) => body.filter.includes(row.paper_id!) && body.filter.includes(row.paper_fp!));
        const query: number[] = body.data[0];
        const norm = (vector: number[]) => Math.hypot(...vector);
        result = { code: 0, data: scoped.map((row) => ({ id: row.id, paper_fp: row.paper_fp,
          distance: row.vector.reduce((dot, value, index) => dot + value * query[index], 0) / (norm(row.vector) * norm(query)),
        })).sort((a, b) => b.distance - a.distance).slice(0, body.limit) };
      } else throw new Error('Unexpected fixture route');
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(result));
  } catch {
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end('{"code":500,"message":"QA protocol assertion failed"}');
  }
});
let ai: AiService | undefined;
try {
  await new Promise<void>((done, reject) => {
    const deadline = setTimeout(() => reject(new Error('Native test bridge did not become ready')), 60_000);
    native.stdout.on('data', () => { if (bridgeOutput.includes('KNOWLEDGE_QA_READY')) { clearTimeout(deadline); done(); } });
    native.once('exit', () => { clearTimeout(deadline); reject(new Error('Native test bridge exited before readiness')); });
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  const apiAddress = api.address();
  assert(apiAddress && typeof apiAddress !== 'string');
  const apiUrl = `http://127.0.0.1:${apiAddress.port}`;
  const transport = createAiTransport(invoke);
  const createAi = (library: LibraryService) => new AiService(library,
    (provider, key, messages, options) => requestCompletion(provider, key, messages, { ...options, transport }), {
      embeddings: (provider, key, texts, options) => requestEmbeddings(provider, key, texts, { ...options, transport }),
      storage: createKnowledgeStorage(invoke), store: createKnowledgeVectorStore(invoke, transport),
      hypergraph: { storage: createHypergraphStorage(invoke) },
    });
  GlobalWorkerOptions.workerSrc = resolve('node_modules/pdfjs-dist/build/pdf.worker.mjs');
  const fixtures = join(directory, 'pdfs');
  execFileSync('python3', ['scripts/qa/create-papers.py', fixtures]);
  let library = new LibraryService(createLibraryStorage(invoke));
  const attention = await library.importPdf(new Uint8Array(await readFile(join(fixtures, 'attention-study.pdf'))), 'attention-study.pdf');
  const education = await library.importPdf(new Uint8Array(await readFile(join(fixtures, 'education-study.pdf'))), 'education-study.pdf');
  for (const paper of [attention, education]) {
    for (const { text } of chunkPaper(paper)) documentTexts.add(text);
  }
  ai = createAi(library);
  const profile = { id: 'qa-provider', name: 'Synthetic Aliyun', baseUrl: `${apiUrl}/v1`, model: 'qa-chat', embeddingModel: 'qa-embedding' };
  await ai.saveProvider(profile, 'qa-only-key');
  const question = 'What helps retain learned material overnight?';
  assert.equal(library.search(question).length, 0);
  const answer = await ai.ask(question, { paperIds: [attention.id] });
  assert.equal(answer.retrieval, 'local-hybrid');
  assert.equal(answer.sources.length, 1);
  assert.equal(answer.sources[0].page, 2);
  assert.equal(answer.sources[0].paperId, attention.id);
  assert.match(answer.sources[0].chunkId!, new RegExp(`^${attention.id}:\\d+$`));
  assert.equal((await qaCounts()).hnswMigration, true, 'the HNSW migration must be recorded');
  const initialIndex = (await assertHnswIndexes([attention.id]))[0];
  const documentInputs = embeddingInputs;
  assert.equal(documentInputs, chunkPaper(attention).length, 'initial indexing must embed every child of the selected paper');
  const requestsBeforeSparse = embeddingRequests;
  await ai.saveProvider({ ...profile, embeddingModel: '' });
  const sparse = await ai.ask('Hippocampal', { paperIds: [attention.id] });
  assert.equal(sparse.retrieval, 'bm25');
  assert.equal(sparse.sources[0].page, 2);
  assert.equal(sparse.sources[0].hitSource, 'bm25');
  assert.equal(embeddingInputs, documentInputs, 'BM25-only questions must not call embeddings');
  assert.equal(embeddingRequests, requestsBeforeSparse);
  await ai.saveProvider(profile);

  await ai.ask(question, { paperIds: [attention.id] });
  assert.equal(embeddingInputs, documentInputs, 'warm index must not re-embed documents');
  ai.dispose();
  await invoke('_qa_reopen');
  assert.deepEqual(await assertHnswIndexes([attention.id]), [initialIndex], 'the persisted graph and vectors must survive SQLite reopen');
  library = new LibraryService(createLibraryStorage(invoke));
  await library.initialize();
  ai = createAi(library);
  await ai.saveProvider(profile, 'qa-only-key');
  await ai.ask(question, { paperIds: [attention.id] });
  assert.equal(embeddingInputs, documentInputs, 'reopened SQLite must restore vector caches');
  assert.deepEqual(await assertHnswIndexes([attention.id]), [initialIndex]);
  for (const kind of ['missing', 'corrupt'] as const) {
    await invoke('_qa_damage_hnsw', { paperId: attention.id, kind });
    const damaged = (await hnswRows())[0];
    assert.deepEqual(vectorIdentity(damaged), vectorIdentity(initialIndex), 'simulate old or damaged topology without changing embeddings');
    assert.notEqual(damaged.graph, initialIndex.graph);
    // Reopen to ensure the query loads the damaged on-disk state from scratch.
    await invoke('_qa_reopen');
    const requestsBeforeRepair = embeddingRequests;
    const repaired = await ai.ask(question, { paperIds: [attention.id] });
    assert.equal(repaired.retrieval, 'local-hybrid');
    assert.equal(repaired.sources[0].paperId, attention.id);
    assert.equal(repaired.sources[0].page, 2);
    assert.equal(embeddingInputs, documentInputs, 'HNSW recovery must reuse persisted embeddings');
    assert.equal(embeddingRequests, requestsBeforeRepair + 1, 'repair should only request the question embedding');
    const restored = (await assertHnswIndexes([attention.id]))[0];
    assert.deepEqual(vectorIdentity(restored), vectorIdentity(initialIndex));
    assert.notEqual(restored.graph, damaged.graph, 'repair must publish a replacement graph');
  }
  const previousChatCount = chatRequests;
  // Use a term absent from this selected paper; generic 'helps' now legitimately matches BM25.
  await assert.rejects(ai.ask('overnight', { paperIds: [education.id] }), /没有可用段落/);
  assert.equal(chatRequests, previousChatCount, 'unrelated selected files must not borrow other documents');
  await assertHnswIndexes([attention.id, education.id]);

  const paperIds = [attention.id, education.id];
  const embeddingRequestsBeforeGraph = embeddingRequests;
  await ai.saveProvider({ ...profile, embeddingModel: '' });
  const fallback = await ai.ask('Hippocampal', { paperIds: [attention.id], ragMode: 'hypergraph' });
  assert.equal(fallback.retrieval, 'bm25', 'an empty Hypergraph must fall back to standard retrieval');
  await ai.buildHypergraph(paperIds, 'light', false);
  assert.equal(graphExtractions, 2);
  await ai.buildHypergraph(paperIds, 'light', false);
  assert.equal(graphExtractions, 2, 'building the same graph twice must reuse its content/model fingerprint');
  await invoke('_qa_reopen');

  const stats = await graphStats(paperIds);
  assert.equal(stats.indexedPaperCount, 2);
  assert.equal(stats.entityCount, 4, 'normalized entity names shared by both PDFs must merge');
  assert.equal(stats.hyperedgeCount, 2);
  assert.equal(stats.hyperCount, 1);
  assert.equal(stats.binaryCount, 1);
  const singleHop = await graphSearch(paperIds, ['hippocampal'], 1);
  assert.deepEqual(singleHop.hyperedges.map(({ paperId }) => paperId), [attention.id]);
  const graph = await graphSearch(paperIds, ['hippocampal']);
  assert.deepEqual(new Set(graph.hyperedges.map(({ paperId }) => paperId)), new Set(paperIds), 'two hops must reach the other paper via the shared entity');
  const learningIds = graph.hyperedges.map(({ memberEntities }) => memberEntities.find(({ name }) => name.toLowerCase() === 'learning')?.id);
  assert(learningIds[0] && learningIds.every((id) => id === learningIds[0]));
  for (const edge of graph.hyperedges) {
    assert.equal(edge.page, 2);
    assert.match(edge.chunkId, new RegExp(`^${edge.paperId}:\\d+$`));
    assert(graph.chunkIds.includes(edge.chunkId));
  }
  assert((await graphSearch([attention.id], ['hippocampal'])).hyperedges.every(({ paperId }) => paperId === attention.id));
  assert.equal((await graphSearch([education.id], ['hippocampal'])).hyperedges.length, 0, 'an unselected paper cannot seed a graph traversal');
  const educationOnly = await graphSearch([education.id], ['feedback']);
  assert.deepEqual(educationOnly.hyperedges.map(({ paperId }) => paperId), [education.id]);
  assert(!JSON.stringify(educationOnly).includes(privateGraphMarker), 'a shared entity cannot reveal a description from an unselected paper');
  const overview = await invoke<HypergraphOverviewPage>('list_hypergraph_overview', {
    scope: { paperIds: [education.id], entityType: 'method', query: 'feedback', offset: 0, limit: 1 },
  });
  assert.equal(overview.total, 1);
  assert.equal(overview.entities[0]?.name, 'Formative feedback');
  assert.deepEqual(overview.hyperedges.map(({ paperId }) => paperId), [education.id]);

  const attentionStatus = stats.papers.find(({ paperId }) => paperId === attention.id);
  const attentionEdge = graph.hyperedges.find(({ paperId }) => paperId === attention.id);
  const attentionPage = attention.pages.find(({ page }) => page === attentionEdge?.page);
  assert(attentionStatus && attentionEdge && attentionPage);
  const attentionBatch: HypergraphPaperBatch = {
    ...attentionStatus, status: 'ready',
    ...graphExtractionFixture(attention.metadata.title, [{ ...attentionPage, chunkIds: [attentionEdge.chunkId] }]),
  };
  await assert.rejects(invoke('save_paper_hypergraph', {
    batch: { ...attentionBatch, hyperedges: attentionBatch.hyperedges.map((edge) => ({ ...edge, page: 1 })) },
  }), /KNOWLEDGE_INVALID/, 'valid chunk IDs paired with the wrong page must be rejected');
  assert.equal((await graphStats(paperIds)).hyperedgeCount, 2, 'an invalid replacement must preserve the committed graph');

  const graphAnswer = await ai.ask('Hippocampal', { paperIds, ragMode: 'hypergraph' });
  assert.equal(graphAnswer.retrieval, 'local-hypergraph');
  assert(graphAnswer.graphContext?.hyperedges.length);
  for (const edge of graph.hyperedges) {
    const source = graphAnswer.sources.find(({ paperId, page, chunkId }) => paperId === edge.paperId && page === edge.page && chunkId === edge.chunkId);
    assert(source, 'graph evidence must map back to its original PDF page and chunk');
    assert(graphAnswer.graphContext.hyperedges.some(({ chunkId, sourceLabel }) => chunkId === edge.chunkId && sourceLabel === source.label),
      'each returned graph relation must reuse the corresponding citation number');
  }
  assert.equal(embeddingRequests, embeddingRequestsBeforeGraph, 'graph construction and keyword retrieval must work with no Embedding model');
  await ai.saveProvider(profile);

  await ai.saveKnowledgeSettings('milvus', `${apiUrl}/milvus`, 'qa-cloud-token');
  const cloud = await ai.ask(question, { paperIds: [attention.id] });
  assert.equal(cloud.retrieval, 'milvus-vector');
  assert.equal(cloud.sources[0].page, 2);
  assert.equal(collections.size, 1, 'cloud vectors must live in one persistent collection');
  const uploaded = cloudUploads;
  assert(uploaded > 0, 'the first cloud question must publish this paper');
  assert.equal((await ai.ask(question, { paperIds: [attention.id] })).retrieval, 'milvus-vector');
  assert.equal(cloudUploads, uploaded, 'a repeated cloud question must not re-upload vectors');
  assert.equal(sourceTextUploaded, false);
  ai.dispose();
  ai = createAi(library);
  await ai.saveProvider(profile, 'qa-only-key');
  await ai.saveKnowledgeSettings('milvus', `${apiUrl}/milvus`, 'qa-cloud-token');
  assert.equal((await ai.ask(question, { paperIds: [attention.id] })).retrieval, 'milvus-vector');
  assert.equal(cloudUploads, uploaded, 'a restarted AI service must verify the complete cloud index without uploading');
  const directChat = await ai.ask('Answer without any document.', { grounding: 'direct' });
  assert.equal(directChat.retrieval, 'none');
  assert.equal(directChat.sources.length, 0);
  await ai.saveKnowledgeSettings('local', '');
  const folder = await library.createFolder('Private QA knowledge');
  await library.categorize([attention.id], [folder.id], 'add');
  const vault = await library.encryptFolder(folder.id, 'qa knowledge password');
  for (let attempt = 0; attempt < 100 && [...collections.values()].some((rows) => rows.some((row) => row.paper_id === attention.id)); attempt += 1) {
    await new Promise((done) => setTimeout(done, 20));
  }
  assert([...collections.values()].every((rows) => rows.every((row) => row.paper_id !== attention.id)),
    'encrypting while using local retrieval must still clean previous cloud vectors');
  assert.equal(ai.getView().knowledgeCleanupError, undefined);
  const publicIndexAfterEncryption = await assertHnswIndexes([education.id]);
  const remainingGraph = await graphStats();
  assert.equal(remainingGraph.indexedPaperCount, 1, 'encryption must remove the graph status with the library snapshot');
  assert.equal(remainingGraph.hyperedgeCount, 1);
  assert.equal(remainingGraph.hyperCount, 0);
  assert.equal(remainingGraph.entityCount, 2, 'one shared entity must survive while two orphaned entities are removed');
  await assert.rejects(invoke('save_paper_hypergraph', { batch: attentionBatch }), /KNOWLEDGE_LOCKED/,
    'even a previously valid graph batch must be rejected once its paper is encrypted');
  const remainingLearning = (await graphSearch(paperIds, ['learning'])).entities.find(({ name }) => name.toLowerCase() === 'learning');
  assert.equal(remainingLearning?.id, learningIds[0]);
  assert.equal((await graphSearch(paperIds, ['hippocampal'])).hyperedges.length, 0);
  const scopesBeforePrivate = nativeGraphScopes.length;
  const privateAnswer = await ai.ask(question, { paperIds: [attention.id], ragMode: 'hypergraph' });
  assert.equal(privateAnswer.retrieval, 'local-hybrid', 'an unlocked encrypted scope must use the Hybrid memory pathway');
  assert.equal(nativeGraphScopes.length, scopesBeforePrivate);
  assert.equal(privateAnswer.sources[0].page, 2);
  assert.deepEqual(await assertHnswIndexes([education.id]), publicIndexAfterEncryption,
    'private vectors and their HNSW topology must stay in unlock-session memory');
  const scopesBeforeMixed = nativeGraphScopes.length;
  const mixedAnswer = await ai.ask('Learning', { paperIds, ragMode: 'hypergraph' });
  assert.equal(mixedAnswer.retrieval, 'local-hypergraph');
  assert.deepEqual(nativeGraphScopes.slice(scopesBeforeMixed), [[education.id]], 'a mixed scope must search the native graph for public papers only');
  assert(mixedAnswer.graphContext?.hyperedges.length && mixedAnswer.graphContext.hyperedges.every(({ paperId }) => paperId === education.id));
  assert(mixedAnswer.sources.some(({ paperId }) => paperId === attention.id), 'the encrypted paper remains available from the Hybrid memory pathway');
  await ai.saveKnowledgeSettings('milvus', `${apiUrl}/milvus`, 'qa-cloud-token');
  const uploadsBeforeLocalGraph = cloudUploads;
  const allGraph = await ai.ask('Learning', { grounding: 'library', ragMode: 'hypergraph' });
  assert.equal(allGraph.retrieval, 'local-hypergraph');
  assert(allGraph.sources.some(({ paperId }) => paperId === attention.id), 'all-document Hypergraph includes unlocked papers even with Milvus configured');
  assert.equal(cloudUploads, uploadsBeforeLocalGraph, 'Hypergraph retrieval must remain local with Milvus configured');
  await ai.saveKnowledgeSettings('local', '');
  const storedBytes = await readFile(database);
  assert.equal(storedBytes.includes(Buffer.from('Neural mechanisms of attention and memory')), false);
  assert.equal(storedBytes.includes(Buffer.from('qa-only-key')), false);
  assert.equal(storedBytes.includes(Buffer.from(privateGraphMarker)), false, 'encrypted Hypergraph text must be erased from SQLite pages');
  await library.lockVault(vault.id);
  await assert.rejects(ai.ask(question, { paperIds: [attention.id] }), /导入或解锁/);
  await assert.rejects(library.unlockVault(vault.id, 'wrong password'));
  await library.unlockVault(vault.id, 'qa knowledge password');
  assert.equal((await ai.ask(question, { paperIds: [attention.id] })).sources[0].page, 2);
  assert.deepEqual(await assertHnswIndexes([education.id]), publicIndexAfterEncryption);
  await library.batchUpdate([education.id], { knowledgeExcluded: true });
  assert.equal((await graphStats()).entityCount, 0, 'excluding a paper must purge its graph rows');
  await assertHnswIndexes([]);
  await library.batchUpdate([education.id], { knowledgeExcluded: false });
  assert.equal((await graphStats()).indexedPaperCount, 0, 're-inclusion must not expose the deleted index');
  await assertHnswIndexes([]);
  await ai.saveProvider({ ...profile, embeddingModel: '' });
  await ai.buildHypergraph([education.id], 'light', false);
  assert.equal((await graphStats()).indexedPaperCount, 1);
  await ai.saveProvider(profile);
  const rebuiltEducation = await ai.ask('Learning', { paperIds: [education.id] });
  assert.equal(rebuiltEducation.retrieval, 'local-hybrid');
  assert(rebuiltEducation.sources.length > 0);
  await assertHnswIndexes([education.id]);
  await library.deletePapers([education.id]);
  await assertHnswIndexes([]);
  const emptyGraph = await graphStats();
  assert.equal(emptyGraph.indexedPaperCount, 0);
  assert.equal(emptyGraph.entityCount, 0, 'deleting the final paper must remove its orphaned entities');
  assert.equal(emptyGraph.hyperedgeCount, 0);
  const finalRows = await qaCounts();
  assert.equal(finalRows.kgMembers, 0);
  assert.equal(finalRows.kgCommunities, 0);
  console.log('PASS: real PDF + Rust HNSW/SQLite FTS5 RRF and native HTTP; BM25-only and semantic page-2 retrieval; selected-file isolation; durable public cache; complete cloud index reused after restart; encryption cleans cloud vectors in local mode; document-free chat.');
  console.log('PASS: HNSW topology and vector bytes survive reopening SQLite; missing and corrupt graphs rebuilt without embedding calls; encryption, lock/unlock, exclusion, re-inclusion and deletion preserve index isolation.');
  console.log('PASS: Hypergraph extraction and fingerprint reuse on real PDF pages; keyword-only two-hop retrieval; citation and scope isolation; encrypted graph erasure, shared entity survival, and orphan collection.');
} finally {
  ai?.dispose();
  if (native.exitCode === null) {
    const timeout = setTimeout(() => { try { process.platform === 'win32' ? native.kill() : process.kill(-native.pid!, 'SIGTERM'); } catch {} }, 5000);
    await invoke('_qa_close').catch(() => undefined);
    await exited;
    clearTimeout(timeout);
  }
  api.closeAllConnections();
  await new Promise<void>((done) => api.close(() => done()));
  await rm(directory, { recursive: true, force: true });
}

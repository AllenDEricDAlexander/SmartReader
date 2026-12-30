# SmartReader 架构与性能复测

这里记录从首页启动、文献检索、打开 PDF 到保存会话的调用关系。前端使用 React，桌面文件操作由 Tauri 承接，持久化由 Rust 和 SQLite 完成。

## 跟踪一次操作

| 场景 | 代码入口 | 职责与约束 |
| --- | --- | --- |
| 打开工作区 | [ReaderApp](../src/app/ReaderApp.tsx) → [启动数据](../src/app/useReaderStartup.ts) → [列表与批注](../src/app/useReaderCollections.ts) | 应用壳负责工作区和交互。纯函数负责合并记录，Hook 负责请求与失效。普通阅读时不展开全库书签、批注和笔记导出列表。原生返回的历史 `paper:` 行不能替代当前可访问的文献。 |
| 恢复标签 | [恢复流程](../src/reader/hooks/useSessionRestore.ts) → [读取顺序](../src/reader/hooks/sessionReadPlan.ts) | 一次会话查询同时提供侧栏数量和恢复计划。按保存顺序排列标签，优先读取活动 PDF，其他文件逐个读取。手动打开文献后，迟到的启动结果不能替换它。关闭、重开同一路径时用来源对象判断读取归属。 |
| 读取本地文件 | [桌面桥](../src/platform/desktopPdfReader.ts) → [命令适配器](../src-tauri/src/file_commands.rs) → [PDF 读取](../src-tauri/src/file_commands/pdf_io.rs) | 每个桥实例只合并同路径且时间重叠的请求。成功和失败都会释放请求。文件操作进入阻塞线程池，文件头、元数据与实际读取长度均受检查。保留元数据和二进制两条 IPC。 |
| 显示 PDF | [延迟加载](../src/viewer/DeferredPdfViewer.tsx) → [渲染会话](../src/viewer/PdfViewerSession.tsx) → [PDF.js](../src/viewer/PdfViewerBridge.tsx) | 窗格共享引擎模块的加载结果，各自持有文档、缩放、回调和超时。注入的渲染器可同步使用。关闭或锁定时撤销 [Blob URL 和字节缓存](../src/cache/pdfResources.ts)。 |
| 搜索和标签 | [文献服务](../src/library/libraryService.ts) → [可见文献索引](../src/library/libraryReadIndex.ts) / [全文索引](../src/library/librarySearch.ts) / [标签统计](../src/library/libraryTagReadModel.ts) | 按 ID 查找可见文献。正文更新只重新编译受影响的文献，元数据更新复用正文分词，阅读进度不重新分词。标签按真实关联一次统计。锁定、解锁和重载时重新构建可见索引。 |
| 保存阅读状态 | [防抖队列](../src/app/useReaderCheckpoints.ts) → [会话适配器](../src/library/readerSessionPersistence.ts) → [原子存储](../src-tauri/src/library_storage.rs) | 普通文献的页码、缩放与标签布局共用一次带 `revision` 的文献库事务。冲突不发布部分结果。加密进度仍经原加密写入路径。旧版 `desktop:` 标签和侧栏状态仍由原生会话单独保存。锁定会丢弃待写入的相关内容。 |
| 查询原生历史和批注 | [数据库入口](../src-tauri/src/db.rs) → [文件列表](../src-tauri/src/db/document_reads.rs) / [批注列表](../src-tauri/src/db/annotation_reads.rs) → [标签投影](../src-tauri/src/db/tag_reads.rs) | 在同一条 SELECT 内读取有序标签 ID。行解码集中在 [read_models](../src-tauri/src/db/read_models.rs)，保留空值、字符串、顺序和无标签记录。无需动态拼接大量查询参数。 |

## 离线对照结果

基线来自本轮改动前的工作区，包含此前首页、列表和阅读导航的改动。两次构建使用同一锁文件和生产构建命令。下表以字节数和操作次数为准，启动时间、内存峰值和磁盘延迟需在目标设备单独测量。

| 场景 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 首页静态 JavaScript 依赖，字节 | 1,419,172 | 782,989 |
| 首页样式，字节 | 445,619 | 212,726 |
| 首页与窗口共用图标，字节 | 865,346 | 58,409 |
| 1,000 条历史与同样的 1,000 条更新合并，文档键读取次数 | 1,001,000 | 3,000 |
| 32 篇文献、100 个标签，统计时检查文献访问权限的次数 | 3,200 | 32 |
| 32 个普通文献标签全部换页和缩放，文献库提交次数 | 33 | 1 |
| 原样再次保存这组标签，文献库提交次数 | 33 | 0 |
| 隐藏 32 条最近阅读记录，文献库提交次数 | 32 | 1 |
| 10 篇各 20 页的文献，更新一篇正文时重新分词的页数 | 200 | 20 |
| 同组文献只修改一篇标题时重新分词的正文页数 | 200 | 0 |
| 20 个重叠请求打开同一路径，原生调用次数 | 40 | 2 |
| 每个列表命中 1,205 行，单个列表执行的 SQL 语句数 | 1,206 | 1 |

- 首屏统计包含 HTML 入口、预载与递归静态导入，排除首次打开文献才加载的渲染引擎。图标使用仓库内现有的 256 像素版本。原始品牌文件保留。
- 会话和标签测试使用真实业务代码、内存存储与模拟原生接口。表中的提交次数只计算文献库事务。两次会话保存仍各有一次原生会话写入。每次实际提交仍要处理文献库快照。
- SQLite 对照使用真实内存数据库，逐项比较最近文献、收藏、单文献批注、全部批注的返回值。SQLite 内部仍按关系查找标签，省下的是应用层往返。
- 文件上限为 128 MiB。单个原生请求可以接管独占的完整 ArrayBuffer。并发调用、注入载荷及局部视图需要独立字节，避免一个消费者转移或修改另一个消费者的缓冲区。已交给阻塞线程的文件读取无法中途取消，关闭后的结果会被丢弃。

## 全文索引计时

[计时脚本](../scripts/qa/benchmark-architecture.ts) 生成 50 篇各 20 页的中英文文献。两版交替先后顺序，预热 3 轮后取 11 轮中位数。搜索一项按每轮 5 次查询的平均值取中位数。脚本逐项比对命中页、顺序、分数和摘要，耗时不设通过阈值。

| 索引操作 | 旧版（毫秒） | 当前（毫秒） |
| --- | ---: | ---: |
| 首次建立完整索引 | 45.054 | 35.750 |
| 修改一篇标题 | 45.617 | 0.496 |
| 更新一篇正文 | 46.769 | 1.751 |
| 查询常见短语，取前 12 条 | 2.208 | 1.221 |

这是本机 macOS 上使用 Bun 1.4.5 的一次样本，旧版索引源文件与 `da7faba` 一致。测量范围限于内存中的词法索引，不含 PDF 解析、库快照复制、SQLite 保存、语义向量或界面渲染。

## 复测命令

在项目根目录执行以下命令。首屏检查需要先构建，第二个路径参数可选，用于比较保存的旧版构建目录。

```sh
bun run build
bun scripts/qa/verify-startup-bundle.ts
# bun scripts/qa/verify-startup-bundle.ts dist /path/to/previous/dist
bun scripts/qa/verify-architecture.ts
bun scripts/qa/benchmark-architecture.ts
bunx vitest run src/app/ReaderArchitecture.test.tsx src/reader/hooks/sessionReadPlan.test.tsx
bunx vitest run src/library/librarySearchIncremental.test.ts src/library/libraryIndexLifecycle.test.ts
bunx vitest run src/platform/desktopPdfReader.test.ts src/viewer/DeferredPdfViewer.test.tsx
cargo test --manifest-path src-tauri/Cargo.toml --locked db::read_tests:: -- --nocapture
cargo test --manifest-path src-tauri/Cargo.toml --locked file_commands::
bun scripts/qa/verify-knowledge.ts
```

不传参数时，计时脚本用当前版本的全量重建作对照。要复测表中的旧版本，可从本地历史提取索引文件。脚本会加载并执行指定目录里的索引模块，请只使用可信的本地源码。

```sh
reference=$(mktemp -d)
mkdir -p "$reference/src/library"
git show da7faba:src/library/librarySearch.ts > "$reference/src/library/librarySearch.ts"
bun scripts/qa/benchmark-architecture.ts "$reference"
```

[架构验证脚本](../scripts/qa/verify-architecture.ts) 会检查最终状态和操作次数。[首屏检查](../scripts/qa/verify-startup-bundle.ts) 会确认 PDF 引擎仍能按需解析且首屏未初始化 Worker。真实桌面复测需使用隔离的应用标识和合成文档，具体步骤见 [桌面复测说明](../README.zh-CN.md#本地桌面复测)。

桌面验收可打开两份 28 页 PDF，分别跳到第 15 页和第 7 页，以第二份为当前标签退出。重启后核对两个标签的顺序、继续阅读位置和双栏各自的页码，独立调整一侧缩放，再核对原始文件校验值。模拟的 AI 服务仅用于本地流程复测。

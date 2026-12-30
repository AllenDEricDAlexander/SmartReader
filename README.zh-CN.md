# SmartReader

<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="SmartReader" width="96">
</p>

<p align="center">
  <a href="https://github.com/AllenDEricDAlexander/SmartReader/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/AllenDEricDAlexander/SmartReader/release.yml?label=Release%20Build" alt="Release Build"></a>
  <a href="https://github.com/AllenDEricDAlexander/SmartReader/releases"><img src="https://img.shields.io/github/v/release/AllenDEricDAlexander/SmartReader?include_prereleases&label=Release" alt="Latest Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License"></a>
  <a href="https://github.com/AllenDEricDAlexander/SmartReader/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-4c566a" alt="Supported Platforms"></a>
</p>

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

一款本地优先的桌面科研文献阅读器、混合语义检索知识库与 Markdown 书稿工作台。

SmartReader 基于 **Tauri v2、React 18、TypeScript、SQLite 与 Rust** 构建，将受管 PDF 阅读、全文索引、学术元数据整理、无损批注、文件夹级加密保险库与可自配的 AI 科研助手整合在同一份本地文献库中。文献导入、离线阅读、批注管理与本地全文检索均无需注册账号或配置任何 AI 服务。

在科研文献库之外，SmartReader 内置可完全离线工作的 **Markdown 书稿工作台**，原生兼容 GitBook、mdBook 与普通 Markdown 目录，支持通过内置 Typst WebAssembly 编译器一键导出带书签与封面的 PDF 或单文件离线 HTML。

## 功能特性

- **受管本地 PDF 文献库与无损阅读批注**
  - 支持原生文件选择、多选导入、递归目录扫描（忽略符号链接）、拖拽及系统 *Open With* 打开；按内容 `SHA-256` 自动去重，**绝不修改磁盘上的原始 PDF**。
  - 基于 `pdfjs-dist` 提取逐页文本并构建本地 SQLite FTS5 倒排索引，跨文献检索支持中英文、学术元数据、页码与上下文预览，点击结果直达命中页。
  - 支持自定义 PDF 目录编辑（含页码偏移批量校正）、双 PDF 左右独立并排对比、高亮/下划线/锚定与页面笔记/书签、批注 JSON 导入导出，以及内嵌离线中文字体的独立笔记汇总 PDF 导出。
- **严谨的学术元数据与多维分类体系**
  - 自动读取 PDF Info、XMP 与自定义字段中的 `DOI`、`Journal`、`PublicationYear`、`PublicationDate`；不以文件创建时间臆测发表年份，不编造未知收录状态；人工修订字段在重新索引与 AI 补全后始终保留。
  - 支持按*研究领域、学科方向、发表年份、期刊类型、论文主题*五个维度自动归类与人工整理，支持最多 8 层子分类及一篇论文归属多个分类（无需复制 PDF）。
- **离线 Markdown 书稿工作台**
  - 原生识别并维护 **GitBook**（`SUMMARY.md`、`.gitbook.yaml`）、**mdBook**（`book.toml`、`src/SUMMARY.md`）以及普通 Markdown 文件夹或单篇 `.md` 文档。
  - 支持所见即所得（`Milkdown`）、源码（`CodeMirror 6`）、预览与分屏四种模式，提供章节拖拽大纲、Shiki 代码高亮、KaTeX 公式、Mermaid 图表、外部磁盘改动防覆盖保护，以及离线 Typst PDF / 单文件 HTML 导出。
- **自配密钥的多厂商 AI 与混合语义检索**
  - 兼容 OpenAI `POST /chat/completions` 协议，支持按会话独立保存厂商与模型、推理思考折叠展示、置顶与分组历史管理、Token 用量统计及跨文献知识超图提取。
  - 内置**纯 Rust HNSW** 本地近似向量引擎（无需额外部署向量数据库或 SQLite 扩展），通过 RRF 融合 HNSW 语义召回与 FTS5/BM25 关键词检索并支持父段落去重重排；同时可选配 **Milvus REST v2** 云端向量模式。
- **文件夹级加密与自定义存储迁移**
  - 分类文件夹支持密码加密（`PBKDF2-SHA-256` + `AES-256-GCM`），锁定后立即关闭相关阅读标签、撤销 `Blob` URL、清空字节缓存与会话私有向量，并丢弃迟到的异步读取或 AI 响应。
  - 支持将 SQLite 文献库与磁盘缓存在线校验迁移至自定义本地目录，并提供 **亮色、暗色、护眼色** 三套桌面主题。

## 项目状态

> [!NOTE]
> SmartReader 当前处于桌面端持续活跃开发的 **Beta 阶段（`v0.3.x`）**，支持 macOS、Windows 与 Linux。本地文献库、文件夹加密、书稿工作台及混合语义检索主链路已覆盖 TypeScript 与 Rust 自动化测试。当前版本暂未提供文献云同步、移动端/浏览器持久化或扫描件 OCR 识别。各预编译安装包按对应版本 Tag 构建，下载后请同步查阅该版本的 [Release 发布说明](https://github.com/AllenDEricDAlexander/SmartReader/releases)。

## 目录

- [快速开始](#快速开始)
- [环境要求](#环境要求)
- [安装](#安装)
- [配置](#配置)
- [使用方法](#使用方法)
- [数据与加密边界](#数据与加密边界)
- [架构与项目结构](#架构与项目结构)
- [测试与验证](#测试与验证)
- [构建与分发](#构建与分发)
- [兼容性与限制](#兼容性与限制)
- [安全](#安全)
- [常见问题](#常见问题)
- [路线图](#路线图)
- [设计与验收文档](#设计与验收文档)
- [贡献指南](#贡献指南)
- [维护者与致谢](#维护者与致谢)
- [许可证](#许可证)

## 快速开始

### 方式一：下载安装包直接使用（普通用户）

1. 前往 [GitHub Releases](https://github.com/AllenDEricDAlexander/SmartReader/releases) 下载匹配当前操作系统与处理器架构的安装包。
2. （推荐）使用同版本附带的 `SHA256SUMS` 校验安装包完整性。
3. 启动 **SmartReader**，通过拖放、文件选择或文件夹导入添加任意 PDF：
   - 文献将自动存入本机 SQLite 文献库（`smartreader.sqlite3`）并建立全文索引，可立即离线阅读、批注与检索。
   - *（可选）* 打开 **设置 → AI 厂商**，填写兼容接口地址、聊天模型、可选的 Embedding 模型及自己的 API Key，即可启用元数据补全、带页码引用的文献问答与语义检索。

### 方式二：从源码启动桌面端（开发者）

确认已安装 [环境要求](#环境要求) 中的 Bun、Rust 工具链及当前平台的 Tauri v2 系统依赖后执行：

```bash
git clone https://github.com/AllenDEricDAlexander/SmartReader.git
cd SmartReader
bun install
bun run tauri
```

#### 验证启动结果

- `bun install` 会通过 `postinstall` 自动将 `pdf.worker.min.mjs`、`cmaps/` 与 `standard_fonts/` 同步到 `public/`。
- `bun run tauri` 编译原生后端并拉起 **SmartReader** 桌面窗口；导入一份 PDF 并重启应用后，文献列表、阅读进度与全文检索结果应正常持久化保留。
- 注意：`bun run dev` 仅启动 Vite 前端开发服务器（`http://localhost:1420`），不包含桌面原生文件访问、SQLite 文献库与原生 AI HTTP 通道。

## 环境要求

从源码构建或开发调试需要以下环境：

| 依赖 | 最低版本 | 推荐 / CI 版本 | 说明 |
| --- | ---: | ---: | --- |
| Bun | `1.4.0` | `1.4.5` | 前端包管理器（`bun.lock`）与 Vitest 运行器 |
| Rust | Stable（`2021` edition） | 最新稳定版 | 通过 `rustup` 安装（含 `cargo`、`rustc`） |
| macOS 构建依赖 | Xcode CLT | macOS 13+ | 提供 Cocoa/WebKit 编译环境与 `codesign` |
| Windows 构建依赖 | MSVC + WebView2 | Windows 10/11 x64 | Visual Studio C++ Build Tools 与 Edge WebView2 |
| Linux 构建依赖 | WebKitGTK 4.1 | Ubuntu 22.04+ / Fedora | 见下方 Ubuntu/Debian 依赖安装命令 |
| Python 3 | `3.9` | `3.11+` | 可选；仅用于 `scripts/qa/create-papers.py` 生成合成测试 PDF |

在 Ubuntu / Debian Linux 上，执行 `bun run tauri` 前请先安装原生依赖：

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev \
  librsvg2-dev patchelf rpm
```

## 安装

### 预编译发行包

每次版本发布都会在 [GitHub Releases](https://github.com/AllenDEricDAlexander/SmartReader/releases) 提供多平台安装包及 `SHA256SUMS` 校验清单：

| 平台 | 架构 | 发行包文件名 |
| --- | --- | --- |
| macOS（Apple Silicon） | `arm64` | `SmartReader_v<VERSION>_aarch64.dmg` |
| macOS（Intel） | `x86_64` | `SmartReader_v<VERSION>_x86_64.dmg` |
| Windows | `x86_64` | `SmartReader_v<VERSION>_windows_x64-setup.exe` |
| Linux（Debian / Ubuntu） | `amd64` | `SmartReader_v<VERSION>_linux_amd64.deb` |
| Linux（RHEL / Fedora） | `x86_64` | `SmartReader_v<VERSION>_linux_x86_64.rpm` |

安装前可校验文件摘要：

```bash
# macOS / Linux
shasum -a 256 -c SHA256SUMS --ignore-missing
```

> [!IMPORTANT]
> macOS `.dmg` 发行包默认采用临时签名（ad-hoc），未经过 Apple 开发者账号公证。将 **SmartReader** 拖入「应用程序」后，若首次打开被 macOS Gatekeeper 拦截，请在确认安装包来源可信后前往 **系统设置 → 隐私与安全性** 点击 **仍要打开**（参见 [Apple 官方说明](https://support.apple.com/zh-cn/102445)）。

### macOS 本机源码打包安装

在 macOS 上完成 `bun install` 后，可通过内置脚本一键构建 Release `.app`、完成临时签名与包标识校验，并原子替换安装到 `/Applications/SmartReader.app`：

```bash
bun install
./scripts/build-install-macos.sh
# 或指定其他绝对安装目录：
./scripts/build-install-macos.sh --install-dir "$HOME/Applications"
```

## 配置

SmartReader 的业务配置均在桌面应用内管理并持久化，日常运行无需手动创建 `.env` 文件。

### 应用内设置项

| 模块 | 配置项 | 是否必填 | 默认值 | 行为说明 |
| --- | --- | --- | --- | --- |
| **AI 厂商** | Base URL | 使用 AI 时必填 | 无 | OpenAI 兼容 HTTP(S) 地址。仅填主机（如 `https://api.example.com`）时自动补 `/v1`；自定义路径前缀与完整 `/chat/completions` 地址原样保留，不重复追加。 |
| **AI 厂商** | 聊天模型与 API Key | 使用 AI 时必填 | 仅本次会话 | 每个厂商可配置主模型与多行可选聊天模型。API Key 支持**仅本次会话**（默认）、**在本机记住**（明文写入本机 SQLite，共用电脑不建议使用）、**加密保存**（至少 8 位密码）。修改服务地址会自动清除旧凭据。 |
| **语义检索** | Embedding 模型与地址 | 使用向量检索时必填 | 回退至 FTS5 全文检索 | 默认复用聊天地址与密钥，也可单独填写 Embedding Base URL（支持完整 `/embeddings` 地址）及密钥；已有阿里云配置推荐 `text-embedding-v4`，保存后可通过**验证向量模型**核对权限与维度。 |
| **向量存储后端** | 本地 HNSW / Milvus REST v2 | 否 | 本地纯 Rust HNSW | 云端模式需配置自建 Milvus REST v2 地址与仅当前会话保存的令牌（集合名为 `smartreader_knowledge_<维度>`），仅上传向量、分块 ID 与指纹，不上传原文，加密文献不进入云端。 |
| **存储位置** | 自定义文献库目录 | 否 | 系统 Tauri AppData | 在 **设置 → 缓存 → 选择文件夹** 中校验后在线迁移 `smartreader.sqlite3` 与受管缓存，并在默认数据目录的 `storage-location.json` 记录新路径。 |
| **账号（可选）** | 浏览器登录 | 否 | 按需恢复 | 启动与本地阅读不会读取账号钥匙串。点击首页侧栏「账号」后才恢复登录并查看个人资料或设备。macOS 将刷新令牌保存在系统钥匙串中，其他平台仅保存在当前进程内存。登录不会上传、同步或切换本机文献库。 |

### 开发与复测环境变量

| 环境变量 | 默认值 | 作用范围 | 说明 |
| --- | --- | --- | --- |
| `SMARTREADER_INSTALL_DIR` | `/Applications` | `build-install-macos.sh` | macOS 本机打包安装的目标目录 |
| `SMARTREADER_QA_PORT` | `17861` | `scripts/qa/*` | 本地模拟 OpenAI / Embedding / Milvus 测试服务的监听端口 |
| `TAURI_ENV_DEBUG` | 未设置 | `vite.config.ts` | Tauri 调试构建时关闭前端代码压缩并输出 Sourcemap |

## 使用方法

重新安装或升级后，可直接使用本地阅读功能。侧栏先显示「账号」，本次运行确认身份后再显示昵称。macOS 在你主动打开账号、登录、更新登录凭据或退出时可能要求授权访问钥匙串。拒绝授权后仍可继续本地阅读，稍后可在账号窗口手动重试。浏览器登录授权有效期为 5 分钟，测试环境需要内网和受信任证书。

### 1. 文献阅读、自定义目录、双栏对比与笔记导出

- **继续阅读** 会在首页显示最近读过且未读完的可用文献。点击即可回到上次页码。已打开的文献会直接切回原标签页。清除最近记录后，仍可从收藏或搜索结果打开保留在本机的文件。
- **全局搜索** 从首页顶部搜索框打开，默认快捷键为 `⌘K` 或 `Ctrl+K`。输入关键词后，按文件、书签、批注、当前文档全文或文献全文筛选结果。用 `↑`、`↓` 选择，按 `Enter` 打开，按 `Esc` 关闭。
- **最近文件、收藏文件与文献库** 共用表格。点击「操作」表头旁的「设置显示列」选择需要的字段，三处共用本机列偏好。每页可显示 `10 / 20 / 50` 条，支持选择当前页或全部筛选结果。最近文件和收藏文件也能按文献标题、作者、期刊、年份、关键词或 DOI 查找。文献库的预览面板显示学术元数据、前台阅读时长和个人批注，窄窗下移到列表下方。
- **目录查找** 支持 PDF 内置目录和自定义目录。打开「目录」后输入章节标题，即使章节处于折叠层级也能找到。按 `Enter` 跳至首个有效页，或用方向键选中同名章节后再跳转。清空关键词即可回到原来的目录树。
- **无损自定义 PDF 目录**：在阅读器打开 **目录 → 编辑目录**，可为无目录 PDF 新建目录、拖拽调整层级，或对印刷页码与 PDF 物理页序存在固定偏差的章节执行**批量校正**（例如选中某章及之后统一 `+2`）。切换标签页保留未保存草稿，支持清空目录或恢复内置目录，不改动原始 PDF。
- **对比阅读** 打开一本书，点击阅读工具栏里的「对比」，选择另一篇文献，或选择标有「当前阅读」的本篇来对照不同页。也可以点「打开本地 PDF」临时对照，文件不会导入文献库。点击对照栏的标题可以换篇。
- **主文献与对照文献** 共用一个阅读标签。查找、书签和批注操作作用于主文献，对照栏的批注只读。点击「退出对比」会保留主文献当前页，恢复单栏缩放和侧栏。也可以从文献库、最近文件或收藏文件依次勾选两篇库内文献，选「对比所选」，先选的一篇作为主文献。
- **联动翻页** 会保留当前页码差。例如主文献第 3 页对应对照文献第 8 页，主文献翻到第 4 页时，对照文献会跟到第 9 页。两侧可独立缩放，拖动中线可调宽度，双击恢复等宽。交换左右或切换标签页会保留各自的页码和缩放。锁定文件夹或解除加密时会清空受影响的阅读内容。
- **独立笔记汇总 PDF 导出**：支持在文献库单篇/多选导出，或在“笔记管理”中跨受管文献与旧路径记录联合导出。生成的 PDF 按文献和页码整理摘录、笔记、高亮颜色、标签与书签备注，并完整内嵌离线中文字体（`NotoSansSC`，约增加 6 MB），确保中文在各类阅读器中均可搜索与复制。

### 2. 我的书稿（Markdown 书稿工作台）

从首页侧栏进入 **我的书稿**，可新建工程、打开本地书稿目录或直接编辑单个 `.md` 文件：

| 书稿类型 | 识别与目录维护方式 |
| --- | --- |
| **GitBook** | 默认使用 `README.md` 与 `SUMMARY.md`，兼容 `.gitbook.yaml` 中的 `root`、`structure.readme`、`structure.summary` 以及分组、嵌套章节与相对路径。 |
| **mdBook** | 从 `book.toml` 读取书名和 `[book].src`（默认 `src/SUMMARY.md`），支持前言、分卷、分隔线、子章节、草稿与后记。 |
| **普通 Markdown** | 单文件模式只读写所选正文；无目录文件夹先按文件层级展示，生成目录或调整结构时才创建目录文件。 |

- 支持在 **编辑 / 源码 / 预览 / 分屏** 间随时切换（`⌘/Ctrl + F` 全书搜索；含前置元数据、公式或扩展语法的章节自动切换源码编辑以保护原始语法）。
- 拖动或重命名章节仅更新目录文件，磁盘原文件路径不变；正文支持自动保存与 `⌘/Ctrl + S` 立即保存，检测到外部磁盘修改时自动阻止覆盖并提示另存副本。
- 支持按整本书、当前章节或含子章节范围导出 **PDF**（带封面、可点击目录、书签与页码，内置离线 Typst WASM 编译）或**单文件离线 HTML**（内嵌本地图片、全文搜索与章节导航）。

### 3. 多厂商 AI 对话与混合语义检索

- **两种回答模式**：
  1. *检索本地文献并附来源*：在所选或全部可访问文献范围内，使用 RRF 融合纯 Rust HNSW 向量召回与 FTS5/BM25 全文召回，经父段落去重与重排后向模型提供带页码摘录；若模型返回不存在的引用标签，仅剔除无效标签并说明，不丢弃整条回答。
  2. *直接与模型对话*：不检索文献库、不附来源（知识库暂无可检索文献时自动启用并明确标注“未检索文献”）。
- **多轮会话与分组管理**：每条会话独立保存厂商、模型、文献范围、回答模式与未发送草稿；支持最多 10 条会话置顶（可拖拽或用上下方向键排序）、自定义可折叠分组、本地中英文历史搜索，以及 `Ctrl+Tab` / `Ctrl+Shift+Tab` 跨标签切换。
- **稳健的流式传输**：流式输出仅在视口接近底部时自动跟随，中途取消不会留下残缺问答；当服务端以 `400/404/405/406/422/501` 拒绝流式或返回非事件流响应时，自动降级为单次非流式请求，鉴权与限额错误则直接上报不重复计费。

## 数据与加密边界

- **SQLite 事务与 `revision` 保护**：默认数据库位于系统 Tauri 应用数据目录下的 `smartreader.sqlite3`。受管文献状态与 PDF BLOB 通过原生二进制 IPC 在同一 SQLite 事务内提交并校验 `revision`，冲突时保留用户输入并提示刷新重试，绝不静默覆盖；旧版 `desktop:` 路径记录保持原身份与历史批注兼容。
- **文件夹加密保护范围**：分类加密采用 Web Crypto 的 `PBKDF2-SHA-256` 与 `AES-256-GCM`，保护库内 PDF、学术元数据、全文索引、阅读状态、书签、批注以及涉及加密文献的 AI 会话（含自定义会话标题），**并非对整个 SQLite 文件做全盘加密**。外层手工分类名称、AI 厂商地址与模型列表仍可见，磁盘原始 PDF 不会被修改或加密。
- **锁定清理与隔离铁律**：
  - 同一篇论文在所有分类入口共用加密状态，不可同时放入两个独立加密文件夹；移动、合并或删除加密目录以及将文献移出加密范围前必须先解除加密，绝不静默降级为明文。
  - 触发锁定后立即关闭相关阅读标签、撤销 `Blob` URL、清空字节缓存与会话内私有向量、取消并清理未完成的笔记导出文件，同时丢弃迟到的读取、索引或 AI 结果。
  - “本地检索”指向量存储与召回计算运行在本机：调用外部 Embedding 或聊天服务时，相关分块文本与问题仍会发送至你所配置的服务地址；加密文献的向量仅驻留在当前解锁会话内存中，绝不写入持久化公开向量表或远端 Milvus。

## 架构与项目结构

```mermaid
flowchart LR
    subgraph UI["React 18 + TypeScript 桌面工作区"]
        Home["首页、文献库与多维分类"]
        Reader["PDF 阅读与双栏对比 (pdfjs-dist)"]
        Books["我的书稿工作台 (Milkdown / CodeMirror / Typst WASM)"]
        AI["AI 助手与知识超图 (OpenAI 兼容 + 混合检索)"]
    end

    subgraph Core["Tauri v2 原生核心层 (Rust)"]
        DB[("SQLite + FTS5 (smartreader.sqlite3)")]
        HNSW["纯 Rust HNSW 向量引擎与缓存"]
        FS["安全文件与笔记 PDF 写入"]
        HTTP["reqwest + Tokio 流式 HTTP"]
    end

    Disk[("本地磁盘 (只读原始 PDF 与 UTF-8 书稿)")]
    Remote["用户配置的 AI / Embedding / Milvus 服务"]

    Home <-->|二进制 IPC 与 Revision 校验| DB
    Reader <-->|受管 BLOB / 自定义目录 / 批注| DB
    Reader -->|只读打开| Disk
    Books <-->|UTF-8 读写与外部变更保护| FS
    FS <--> Disk
    AI <-->|RRF 混合召回| HNSW
    HNSW <--> DB
    AI <-->|Tauri Channel 流式转发| HTTP
    HTTP <--> Remote
```

```text
.
├── src/
│   ├── account/        # 可选浏览器登录、个人资料与登录设备管理界面
│   ├── ai/             # OpenAI 兼容客户端、流式会话、分组置顶、知识超图与混合语义检索
│   ├── annotations/    # 书签、高亮、下划线、笔记模型与选区锚点
│   ├── app/            # 桌面顶层壳层 (ReaderApp)、标签导航与 --sr-* 三主题变量
│   ├── cache/          # PDF 内存字节缓存与 Blob URL 生命周期管理
│   ├── commands/       # 全局命令注册表与快捷键冲突管理
│   ├── components/     # 跨工作区共用文献表格 BookList、浮层菜单 BookListMenu 与分页 Hook
│   ├── documents/      # 阅读标签页、阅读进度与前进/后退导航历史
│   ├── favorites/      # 收藏状态与批量取消收藏处理
│   ├── home/           # 首页仪表盘、侧栏导航、最近文件/收藏/书签工作区
│   ├── library/        # 受管 PDF 导入去重、元数据提取、分类树、AES-GCM 加密与笔记 PDF 导出
│   ├── manuscripts/    # GitBook / mdBook / Markdown 书架、编辑器与 Typst PDF / HTML 导出
│   ├── persistence/    # 类型化持久化接口与防抖写入封装
│   ├── platform/       # 原生文件选择、目录扫描、拖放、Open With 与 Tauri 桥接
│   ├── preferences/    # 亮色 / 暗色 / 护眼色主题切换与启动恢复偏好
│   ├── reader/         # 阅读工作区、侧边抽屉、自定义目录编辑器与前台阅读计时
│   ├── search/         # 中英文分词与跨文献倒排检索辅助
│   ├── settings/       # 设置原语组件、AI 厂商配置与存储目录迁移界面
│   ├── tags/           # 文献与批注标签管理
│   ├── viewer/         # pdfjs-dist 渲染隔离层、页面预览缓存与划词批注菜单
│   └── workspaces/     # 阅读器对照窗格、选篇及批注和书签管理
├── src-tauri/src/
│   ├── account/            # 原生登录授权回调与 macOS 钥匙串 / 进程内会话存储
│   ├── db.rs               # SQLite 初始化与增量迁移管理 (001..013)
│   ├── db/                 # 文献与批注的 SQLite 读查询、标签投影与行解码
│   ├── file_commands/      # 原生 PDF 只读操作、目录扫描与文件管理器集成
│   ├── library_storage.rs  # 文献状态、PDF BLOB 原子事务提交与 revision 校验
│   ├── manuscript_files.rs # UTF-8 书稿读写、符号链接拦截、批量保存与导出写入
│   ├── notes_export.rs     # 笔记汇总 PDF 独占创建、分块写入与失败自动清理
│   ├── ai_http.rs          # 原生兼容 HTTP/SSE 流式请求、取消控制与敏感错误脱敏
│   ├── ai_usage.rs         # 本地 AI 请求次数与 Token 用量统计存储
│   ├── knowledge_hypergraph.rs # 跨文献概念超图持久化与查询
│   ├── knowledge_vectors.rs    # 文献范围校验与 HNSW + FTS5 RRF 混合召回
│   ├── knowledge_vectors/      # 纯 Rust HNSW 构图、序列化、校验恢复与 128 MiB 缓存
│   ├── storage_location/       # SQLite 在线备份、完整性校验与自定义存储目录切换
│   ├── file_commands.rs        # 原生 PDF 读取、递归目录扫描与文件检查
│   └── migrations/             # 只增不改的 SQLite 增量迁移脚本
└── scripts/
    ├── build-install-macos.sh  # macOS 本机 .app 打包、临时签名、校验与原子安装脚本
    └── qa/                     # 合成论文生成器、本地模拟 AI/Milvus 服务与端到端复测脚本
```

## 测试与验证

### 类型检查、单元测试与构建

```bash
# TypeScript 类型检查
bun run typecheck

# 前端单元与组件测试（Vitest + Testing Library）
bun run test

# 前端生产构建验证
bun run build

# 首屏依赖和文献库操作次数复测
bun scripts/qa/verify-startup-bundle.ts
bun scripts/qa/verify-architecture.ts

# Rust 代码格式检查
cargo fmt --manifest-path src-tauri/Cargo.toml --check

# Rust 原生存储、文件与 HNSW 单元测试
cargo test --manifest-path src-tauri/Cargo.toml
```

### 本地桌面复测

仓库内置完整的无密钥复测脚本（仅需项目已有的 Bun，生成合成 PDF 需 Python 3，无需真实厂商 API Key）：

```bash
# 1. 知识库独立联合复测（无需启动 GUI，自动覆盖原生 SQLite、HNSW 图损坏恢复、加密清理与本机 Milvus 夹具）
bun scripts/qa/verify-knowledge.ts

# 2. 生成 4 份合成论文（含 1 份重复内容用于验证去重）并启动本地兼容 API 模拟服务
python3 scripts/qa/create-papers.py /tmp/smartreader-qa-papers
bun scripts/qa/mock-ai.mjs

# 3. 在另一终端执行无界面业务全链路串联复测
bun scripts/qa/verify-workflow.ts /tmp/smartreader-qa-papers

# 4. 固定种子 HNSW 召回率、构图耗时与热/冷查询延迟基准测试
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib benchmark_hnsw -- --ignored --nocapture --test-threads=1

# 5. 构建独立标识的 macOS QA 应用包，隔离正式版用户数据目录后进行真实桌面 GUI 验收
bunx tauri build --debug --bundles app --config '{"identifier":"com.smartreader.qa20261011","productName":"SmartReader QA"}'
open "src-tauri/target/debug/bundle/macos/SmartReader QA.app"
```

在 `SmartReader QA` 应用的 AI 设置中可使用以下本地模拟端点（可通过 `SMARTREADER_QA_PORT` 调整端口，`qa-only-key` 与 `qa-cloud-token` 均为仅供本机复测的固定假凭据）：

| 测试场景 | Base URL | 模型 / 令牌 | API Key |
| --- | --- | --- | --- |
| 主配置与元数据补全 | `http://127.0.0.1:17861/v1` | `qa-primary` | `qa-only-key` |
| 普通聊天与流式输出 | `http://127.0.0.1:17861/v1` | `qa-chat` | `qa-only-key` |
| Embedding 向量生成 | `http://127.0.0.1:17861/v1` | `qa-embedding` | `qa-only-key` |
| 自定义兼容路径前缀 | `http://127.0.0.1:17861/alt/v1` | `qa-secondary` | `qa-only-key` |
| 限额报错处理 | `http://127.0.0.1:17861/v1` | `qa-rate-limit` | `qa-only-key` |
| 5 秒延迟与流式取消 | `http://127.0.0.1:17861/v1` | `qa-slow` | `qa-only-key` |
| 长回答与滚动跟随 | `http://127.0.0.1:17861/v1` | `qa-long` | `qa-only-key` |
| Milvus REST v2 模拟端 | `http://127.0.0.1:17861/milvus` | 令牌：`qa-cloud-token` | — |

> [!TIP]
> 导入合成论文后，选择 `attention-study.pdf` 提问 `What helps retain learned material overnight?` 预期引用命中**第 2 页**；仅勾选 `education-study.pdf` 提问同题则预期报告无可用段落。脚本测试结果不替代真实桌面重启操作与真实厂商凭据验收。

## 构建与分发

### macOS DMG 本机打包

```bash
# 为当前 Mac 架构打包 DMG（产物位于 src-tauri/target/release/bundle/dmg/）
bunx tauri build --bundles dmg

# 构建同时支持 Apple Silicon 与 Intel Mac 的通用（Universal）DMG
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bunx tauri build --target universal-apple-darwin --bundles dmg
```

### 应用内更新

从 0.3.2 起，SmartReader 默认在每次启动时后台检查一次 [GitHub Releases](https://github.com/AllenDEricDAlexander/SmartReader/releases/latest) 的最新稳定版。发现新版本后，右下角会出现提示，保留当前阅读和输入焦点。点击「查看更新」可查看更新说明和安装包大小，关闭提示后本次启动不再主动提醒。下载和安装均需确认。已是最新版或网络不可用时，启动检查不会弹窗。读取偏好失败时会跳过自动检查。

在「设置 → 版本信息 → 软件更新」关闭「启动时自动检查更新」并保存，即可停用后续启动检查。首页底栏及设置中的「检查更新」仍然可用。0.3.1 用户可通过该入口升级，0.3.0 及更早公开版本需要先手动安装一次新版。macOS 用户请选择对应芯片的 DMG，将 SmartReader 放入「应用程序」后再运行。

点击「下载更新」后可以查看进度或取消。应用核对包大小、SHA-256、签名、版本和目标平台后才允许「安装并重启」。选择「稍后安装」会在本次运行期间保留已验证的安装包，退出后需重新下载。安装前会保存书稿、阅读进度和会话。如有未保存的编辑或写入失败，请按提示处理后重试。网络或权限问题也可通过「GitHub 发布页」手动下载安装。

### 多平台自动化发布流水线

维护者将与应用公钥配对的专用签名私钥配置为仓库 Actions Secret `TAURI_SIGNING_PRIVATE_KEY`，并在仓库外安全备份。不要在版本库中保存私钥。每次发布前同步 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 与 `src-tauri/Cargo.lock` 中的应用版本，更新 [RELEASE_NOTES.md](RELEASE_NOTES.md)，执行 `bun scripts/release/verify-manifest.mjs`，将提交推送到默认分支后再推送对应的 `vMAJOR.MINOR.PATCH` 标签。

[发布工作流](.github/workflows/release.yml) 校验标签和提交，构建 macOS 双架构 DMG 及应用内更新包、Windows x64 NSIS、Linux x64 DEB 和 RPM。发布任务单独对五个更新包签名并验签，生成 `SHA256SUMS` 和 `latest.json`。全部九个文件上传到草稿并通过远端摘要校验后才发布。工作流不会覆盖已存在的发布或草稿。macOS 构建采用临时签名，更新包签名与 Apple 公证是两个独立步骤。

## 兼容性与限制

| 边界维度 | 当前支持范围与上限 |
| --- | --- |
| **桌面平台** | macOS（`arm64`、`x86_64`）、Windows（`x86_64`）、Linux（`x86_64` `.deb` / `.rpm`） |
| **PDF 导入** | 单份 PDF 上限 `128 MiB`；目录导入不跟随符号链接；无文本层的扫描件可导入阅读，但不会被标记为已完成全文识别（暂不支持 OCR） |
| **PDF 读写范围** | 原始 PDF 严格只读；不包含 PDF 页面/正文编辑写回、从 PDF 导出图片、OCR 或直接打印 |
| **知识库向量** | 单篇文献及单次私有会话向量上限均为 `20,000` 个分块、`8,388,608` 个浮点值；公开文献解码图使用 `128 MiB` 常驻缓存预算；聊天请求超时上限 `120 秒` |
| **Markdown 书稿** | 仅支持 UTF-8 文本；单文本文件上限 `4 MiB`，整书最多 `2,000` 个文本文件、合计 `32 MiB`；单张图片上限 `20 MiB`，单次导出上限 `256 MiB`；不跟随符号链接、不执行外部 mdBook 预处理器、不下载远程图片 |

## 安全

请**不要**在公开的 GitHub Issues 中报告安全漏洞。有关安全边界说明与私密漏洞报告流程，请查阅 [SECURITY.md](SECURITY.md#安全策略)。

## 常见问题

### 使用 `bun run dev` 打开浏览器页面后无法导入 PDF 或保存文献库？

`bun run dev` 仅启动纯前端 Vite 开发壳，不包含 Tauri 原生文件访问、SQLite 存储与桌面 HTTP 通道。本地开发与桌面验收请始终运行 `bun run tauri`。

### 切换分支或更新依赖后 PDF 中文显示异常或提示缺少 `pdf.worker.min.mjs`？

重新执行 `postinstall` 将 `pdfjs-dist` 的本地 worker、CMap 与标准字体同步至 `public/`：

```bash
bun run postinstall
```

### 聊天接口可用，但点击“验证向量模型”返回 `404` 或报错？

部分专用聊天部署并未在同一路径下提供 `/embeddings` 接口。请在 **设置 → AI 厂商** 中填写账号实际可用的独立 **Embedding Base URL** 并重新输入对应密钥；若暂不配置 Embedding 模型，仍可正常使用本地 FTS5 全文检索。

### 将存储目录迁移到外接磁盘后，拔下磁盘启动应用报错？

在 **设置 → 缓存** 迁移存储位置后，默认应用数据目录下的 `storage-location.json` 会指向新目录。当外接磁盘未连接时，SmartReader 不会静默新建空白数据库覆盖你的记录；请重新连接外接磁盘后再启动，或在拔除磁盘、回退旧版本前先执行**恢复默认位置**。

## 路线图

- [x] 本地 SQLite 科研文献库、`SHA-256` 内容去重与中英文 FTS5 全文检索
- [x] 无损 PDF 批注、自定义目录编辑器、双 PDF 并排对比与离线笔记汇总 PDF 导出
- [x] 文件夹级 `AES-256-GCM` 加密保护与锁定即刻清理机制
- [x] 纯 Rust HNSW + FTS5 混合语义检索、Milvus REST v2 云向量模式与知识超图
- [x] 离线 GitBook / mdBook / Markdown 书稿工作台与 Typst WASM PDF / 单文件 HTML 导出
- [x] macOS、Windows、Linux 多平台自动化构建与发布流水线（`v0.3.0`）
- [ ] 面向无文本层扫描版 PDF 的可选本地 OCR 识别流程
- [ ] 基于 `LibraryStorage` `revision` 边界的跨设备端到端加密同步

## 设计与验收文档

- [架构分层、性能对照与复测方法](docs/SmartReader-架构与性能.md)
- [桌面文献库与 AI 实施计划](docs/superpowers/plans/2026-10-11-research-library-ai.md)
- [桌面科研功能验收记录](docs/superpowers/reports/2026-10-11-desktop-research-validation.md)
- [知识库语义检索实施计划](docs/superpowers/plans/2026-10-13-knowledge-vectors.md)
- [知识库验证记录](docs/superpowers/reports/2026-10-13-knowledge-validation.md)
- [原始 PDF 阅读器设计规范](docs/superpowers/specs/2026-06-15-smartreader-pdf-reader-design.md)
- [原始 PDF 阅读器实施计划](docs/superpowers/plans/2026-06-15-smartreader-pdf-reader.md)
- [PDF 核心能力补全计划](docs/superpowers/plans/2026-06-16-smartreader-pdf-core-completion.md)

## 贡献指南

欢迎通过 [GitHub Issues](https://github.com/AllenDEricDAlexander/SmartReader/issues) 反馈问题或提出功能建议，也欢迎提交 Pull Request！动手编写较大改动前，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md#贡献指南) 了解开发环境搭建、数据安全红线、三套主题复用规范及提交前分层验证命令。

## 维护者与致谢

### 维护者

- [@AllenDEricDAlexander](https://github.com/AllenDEricDAlexander) — 项目作者与维护者

### 致谢

感谢 [Tauri](https://tauri.app/)、[PDF.js](https://mozilla.github.io/pdf.js/)、[SQLite](https://www.sqlite.org/) / [rusqlite](https://github.com/rusqlite/rusqlite)、[Milkdown](https://milkdown.dev/)、[CodeMirror 6](https://codemirror.net/) 与 [Typst](https://typst.app/) 等优秀开源项目提供的基础能力。

## 许可证

SmartReader 源代码基于 [MIT License](LICENSE) 开源。

仓库内置并随安装包 `licenses/` 目录分发的离线开源字体保留各自原有的开源许可条款：

- **Noto Sans SC**（[`OFL-NotoSansSC.txt`](src/library/assets/OFL-NotoSansSC.txt)）— SIL Open Font License 1.1
- **JetBrains Mono**（[`OFL-JetBrainsMono.txt`](src/manuscripts/pdf/assets/OFL-JetBrainsMono.txt)）— SIL Open Font License 1.1
- **New Computer Modern Math**（[`NOTICE-NewCM.txt`](src/manuscripts/pdf/assets/NOTICE-NewCM.txt)）— GUST Font License

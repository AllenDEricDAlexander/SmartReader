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
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

A local-first desktop research PDF reader, hybrid-RAG knowledge base, and Markdown manuscript workbench.

SmartReader unifies academic PDF reading, full-text indexing, metadata curation, non-destructive annotations, encrypted folder vaults, and user-configured AI assistance inside a single local SQLite library—built with **Tauri v2, React 18, TypeScript, and Rust**. Importing, reading, annotating, and searching papers work completely offline without an account or AI API key.

Alongside your paper library, SmartReader provides an offline **Markdown Manuscript Workbench** compatible with GitBook, mdBook, and plain Markdown folders, compiling directly to print-ready PDFs (via an embedded Typst WebAssembly worker) or self-contained single-file HTML.

## Features

- **Managed Local PDF Library & Read-Only Annotations**
  - Import PDFs via native file picker, recursive directory scan, drag-and-drop, or OS *Open With* (SHA-256 content deduplication; original disk PDFs are never modified).
  - Full-text page extraction (`pdfjs-dist`) and local SQLite FTS5 search across English, CJK text, metadata, and page snippets with one-click page jump.
  - Non-destructive custom PDF outline editor (including batch page-offset calibration), side-by-side dual-PDF comparison, highlights, underlines, anchored/page notes, bookmarks, JSON annotation import/export, and standalone CJK-ready notes summary PDF export.
- **Academic Metadata & Multi-Dimensional Taxonomy**
  - Deterministic extraction from PDF Info, XMP, and custom fields (`DOI`, `Journal`, `PublicationYear`, `PublicationDate`) without guessing from file creation timestamps or fabricating publication status; manual edits are preserved across re-indexing and AI completion.
  - Automatic and manual organization across 5 dimensions (*Research Field, Discipline, Publication Year, Venue Type, Research Topic*) with up to 8 folder nesting levels and multi-category assignment without duplicating files.
- **Local Markdown Manuscript Workbench**
  - First-class support for **GitBook** (`SUMMARY.md`, `.gitbook.yaml`), **mdBook** (`book.toml`, `src/SUMMARY.md`), and plain Markdown directories or single `.md` files.
  - Switch between WYSIWYG (`Milkdown`), Source (`CodeMirror 6`), Preview, and Split views with drag-and-drop chapter outlines, Shiki syntax highlighting, KaTeX math, Mermaid diagrams, external-change overwrite protection, and offline Typst PDF / single-file HTML export.
- **Bring-Your-Own-Key AI & Hybrid Semantic Search**
  - Multi-provider OpenAI-compatible chat (`POST /chat/completions`) with per-conversation provider/model selection, collapsible reasoning blocks, pinned/grouped history, token usage metrics, and knowledge hypergraph extraction.
  - Hybrid RAG combining **pure Rust HNSW** approximate vector search (no external database or SQLite extension required) with **FTS5/BM25** via Reciprocal Rank Fusion (RRF), plus optional **Milvus REST v2** vector mode.
- **Folder-Level Encryption & Storage Portability**
  - Password-encrypted categories (`PBKDF2-SHA-256` + `AES-256-GCM`) protect managed PDFs, metadata, full-text indexes, annotations, and linked AI chats, purging tabs, `Blob` URLs, byte caches, and private session vectors immediately on lock.
  - One-click online migration of the SQLite library and disk caches to a custom local folder, plus **Light, Dark, and Eye-Care** desktop themes.

## Project Status

> [!NOTE]
> SmartReader is currently in **active Beta (`v0.3.x`)** for desktop platforms (macOS, Windows, and Linux). Core local library, encryption, manuscript authoring, and hybrid RAG workflows are covered by automated TypeScript and Rust test suites. Cloud paper synchronization, mobile/web persistence, and scanned-PDF OCR are not currently implemented. Prebuilt installers correspond to their respective release tags—always check the release notes for your downloaded version.

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Usage](#usage)
- [Data and Encryption Boundaries](#data-and-encryption-boundaries)
- [Architecture and Project Structure](#architecture-and-project-structure)
- [Testing and Verification](#testing-and-verification)
- [Building and Packaging](#building-and-packaging)
- [Compatibility and Limits](#compatibility-and-limits)
- [Security](#security)
- [FAQ and Troubleshooting](#faq-and-troubleshooting)
- [Roadmap](#roadmap)
- [Design and Validation Docs](#design-and-validation-docs)
- [Contributing](#contributing)
- [Maintainers and Acknowledgments](#maintainers-and-acknowledgments)
- [License](#license)

## Quick Start

### Option 1: Install a Prebuilt Release (End Users)

1. Download the installer for your OS and CPU architecture from [GitHub Releases](https://github.com/AllenDEricDAlexander/SmartReader/releases).
2. Verify the installer checksum against `SHA256SUMS` attached to the release (optional but recommended).
3. Launch **SmartReader** and drag in or select any PDF file:
   - Your paper is stored in the local SQLite library (`smartreader.sqlite3`) and indexed immediately for offline reading and full-text search.
   - *(Optional)* Open **Settings → AI Providers** to add an OpenAI-compatible Base URL, chat model, optional Embedding model, and your own API key to enable metadata completion, cited Q&A, and semantic search.

### Option 2: Run from Source (Developers)

Ensure [Bun](#prerequisites), the Rust stable toolchain, and platform Tauri v2 dependencies are installed, then run:

```bash
git clone https://github.com/AllenDEricDAlexander/SmartReader.git
cd SmartReader
bun install
bun run tauri
```

#### Verify the Launch

- `bun install` copies `public/pdf.worker.min.mjs`, `public/cmaps/`, and `public/standard_fonts/` automatically via `postinstall`.
- `bun run tauri` compiles the Rust backend and opens the native **SmartReader** desktop window. Importing a PDF and refreshing or restarting the app should persist your library, reading progress, and full-text search results.
- Note: `bun run dev` starts only the Vite browser shell (`http://localhost:1420`) without native filesystem access, SQLite storage, or desktop AI HTTP channels.

## Prerequisites

Building or running SmartReader from source requires the following environment:

| Dependency | Minimum | Recommended / CI | Notes |
| --- | ---: | ---: | --- |
| Bun | `1.4.0` | `1.4.5` | Package manager (`bun.lock`) and Vitest runner |
| Rust | Stable (`2021` edition) | Latest stable | Installed via `rustup` (`cargo`, `rustc`) |
| macOS build tools | Xcode CLT | macOS 13+ | Required for macOS Cocoa/WebKit & `codesign` |
| Windows build tools | MSVC + WebView2 | Windows 10/11 x64 | Visual Studio C++ Build Tools & Edge WebView2 |
| Linux build tools | WebKitGTK 4.1 | Ubuntu 22.04+ / Fedora | See Linux package command below |
| Python 3 | `3.9` | `3.11+` | Optional; only used by `scripts/qa/create-papers.py` |

On Ubuntu/Debian Linux, install the native Tauri v2 libraries before running `bun run tauri`:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev \
  librsvg2-dev patchelf rpm
```

## Installation

### Prebuilt Release Packages

Each tagged release publishes verified installers and a `SHA256SUMS` manifest on [GitHub Releases](https://github.com/AllenDEricDAlexander/SmartReader/releases):

| Platform | Architecture | Release Artifact |
| --- | --- | --- |
| macOS (Apple Silicon) | `arm64` | `SmartReader_v<VERSION>_aarch64.dmg` |
| macOS (Intel) | `x86_64` | `SmartReader_v<VERSION>_x86_64.dmg` |
| Windows | `x86_64` | `SmartReader_v<VERSION>_windows_x64-setup.exe` |
| Linux (Debian / Ubuntu) | `amd64` | `SmartReader_v<VERSION>_linux_amd64.deb` |
| Linux (RHEL / Fedora) | `x86_64` | `SmartReader_v<VERSION>_linux_x86_64.rpm` |

Verify a downloaded installer before opening it:

```bash
# macOS / Linux
shasum -a 256 -c SHA256SUMS --ignore-missing
```

> [!IMPORTANT]
> Release macOS `.dmg` bundles use ad-hoc code signing without Apple Developer ID notarization. After dragging **SmartReader** to `/Applications`, if macOS Gatekeeper blocks the first launch, open **System Settings → Privacy & Security** and click **Open Anyway** ([Apple Support guide](https://support.apple.com/en-us/102445)).

### Local macOS App Bundle Install

To build a release `.app` from source, sign it ad-hoc, verify its bundle identifier and signature, and install it atomically to `/Applications/SmartReader.app`:

```bash
bun install
./scripts/build-install-macos.sh
# Or install into a custom absolute path:
./scripts/build-install-macos.sh --install-dir "$HOME/Applications"
```

## Configuration

SmartReader stores runtime configuration locally inside the application—no `.env` file is required to run the desktop app.

### In-App Settings

| Area | Setting | Required | Default | Behavior |
| --- | --- | --- | --- | --- |
| **AI Providers** | Base URL | For AI chat | None | OpenAI-compatible HTTP(S) URL. Bare origins (e.g. `https://api.example.com`) auto-append `/v1`; custom path prefixes and full `/chat/completions` URLs are preserved as-is. |
| **AI Providers** | Chat Models & API Key | For AI chat | Session-only key | Supports primary + multiple optional models per provider. API keys can be stored **Session only** (default), **Remember on this device** (plaintext in local SQLite—avoid on shared machines), or **Encrypted** (8+ character password). Changing a Base URL clears stored credentials. |
| **Semantic Search** | Embedding Model & Base URL | For vector RAG | Falls back to FTS5 | Reuses the chat Base URL and key by default, or accepts a dedicated Embedding Base URL (including full `/embeddings` endpoints) and key. Use **Verify Embedding Model** to confirm access and vector dimension. |
| **Vector Backend** | Local HNSW vs. Milvus REST v2 | No | Local Rust HNSW | Cloud vector mode connects to a user-provided Milvus REST v2 URL with a session-only token (`smartreader_knowledge_<dim>` collections), uploading only vectors, chunk IDs, and fingerprints—never raw paper text or encrypted papers. |
| **Storage Location** | Custom Library Folder | No | OS Tauri AppData | **Settings → Cache → Choose Folder** migrates `smartreader.sqlite3` and tracked disk caches online after verification, recording the target path in `storage-location.json`. |
| **Account (Optional)** | Browser Sign-In | No | Restore on demand | Startup and local reading do not access the account Keychain item. Open **Account** in the sidebar to restore your session and view your profile or devices. Refresh tokens stay in macOS Keychain or process memory on Windows/Linux. Signing in never uploads, syncs or switches your local library. |

### Development and QA Environment Variables

| Variable | Default | Scope | Purpose |
| --- | --- | --- | --- |
| `SMARTREADER_INSTALL_DIR` | `/Applications` | `build-install-macos.sh` | Target directory for local macOS `.app` installation |
| `SMARTREADER_QA_PORT` | `17861` | `scripts/qa/*` | Local loopback port for the mock OpenAI/Embedding/Milvus QA server |
| `TAURI_ENV_DEBUG` | Unset | `vite.config.ts` | Disables minification and enables sourcemaps during debug Tauri builds |

## Usage

After reinstalling or upgrading, you can start reading immediately. The sidebar shows **Account** until your identity is confirmed for this run, then shows your nickname. macOS may ask for Keychain access when you open Account, sign in, refresh your credentials or sign out. If you decline, you can keep reading and retry from Account later. Browser authorization expires after five minutes. The test service requires an internal connection and a trusted certificate.

### 1. PDF Library, Custom Outlines, Comparison, and Notes Export

- **Resume reading** on Home returns to the last page of your most recently read, unfinished document. An open document reuses its existing tab. Clearing the recent list keeps local files available through Favorites and search.
- **Global search** opens from the search box at the top of Home or with `⌘K` or `Ctrl+K` by default. Filter matches by file, bookmark, annotation, current document, or library text. Use `↑` and `↓` to select a result, `Enter` to open it, and `Esc` to close search.
- **Recent files, Favorites, and Library** share column preferences on this device. Use the column icon next to Actions to choose fields or restore the defaults. Select the current page or all filtered results, with `10 / 20 / 50` rows per page. Recent files and Favorites also match the paper title, authors, journal, year, keywords, and DOI. In the library, the preview moves below the list in narrow windows.
- **Outline search** finds chapter titles inside collapsed branches of built-in and custom PDF outlines. Press `Enter` to go to the first valid destination, or use the arrow keys to choose among chapters with similar titles. Clearing the search restores the previous tree.
- **Custom PDF Outlines**: Open **Outline → Edit Outline** in the reader to create an outline for PDFs lacking bookmarks, nest/reorder chapters, or apply **Batch Offset** (for example, `+2` from the selected chapter onward when printed page numbers differ from PDF page indices). Custom outlines never alter the original PDF and can be cleared or restored to the built-in outline at any time.
- **Compare while reading** by choosing **Compare** in the PDF toolbar. Pick another paper, select the current book to view two pages at once, or open a local PDF temporarily without importing it. Click the reference title to replace it.
- **Both views share one document tab.** Search, bookmarks and editing apply to the main book. Reference annotations are read-only. **Exit comparison** keeps your current page and restores the original zoom and sidebar. You can also select two managed papers in Library, Recent files or Favorites and choose **Compare selected**. The first selection becomes the main book.
- **Linked paging** keeps the initial page difference. Linking pages 3 and 8 means turning to page 4 in the main book takes the reference to page 9. Zoom each side independently. Drag the divider to resize the panes or double-click to restore equal widths. Swapping sides and switching tabs preserve each view’s page and zoom. Locking a folder or removing its encryption clears the affected views.
- **Standalone Notes Summary PDF**: Select one or multiple papers in Library (or Notes Management across both managed papers and legacy path documents) to export a structured summary PDF sorted by paper and page number—complete with highlights, underlines, colors, tags, quotes, timestamps, and bookmark notes. An offline CJK font (`Noto Sans SC`, ~6 MB) is embedded so exported notes remain searchable and copyable across PDF viewers.

### 2. Markdown Manuscript Workbench

Open **My Manuscripts** from the Home sidebar to create a new project, open an existing book folder, or edit a standalone `.md` file offline:

| Format | Detection and Structure Rules |
| --- | --- |
| **GitBook** | Uses `README.md` and `SUMMARY.md` by default; honors `root`, `structure.readme`, and `structure.summary` in `.gitbook.yaml`, including groups, nested chapters, and relative links. |
| **mdBook** | Reads book title and `[book].src` from `book.toml` (`src/SUMMARY.md` by default), supporting prefaces, parts, separators, nested chapters, drafts, and suffixes. |
| **Plain Markdown** | Edits single `.md` files in place; folders without a summary display the filesystem hierarchy until you generate a summary or reorder chapters. |

- Switch between **Edit**, **Source**, **Preview**, and **Split** modes (`⌘/Ctrl + F` searches across the entire book; chapters with YAML frontmatter, math, or extended directives open in Source mode automatically to preserve syntax).
- Reordering or renaming chapters updates the summary without renaming underlying files on disk; auto-save (`⌘/Ctrl + S` for immediate save) halts and prompts to save a copy if external disk modifications are detected.
- Export the full book, current chapter, or chapter subtree to **PDF** (cover, clickable TOC, PDF bookmarks, page numbers via offline Typst WASM) or **single-file HTML** (inlined local images, search, and chapter navigation).

### 3. Multi-Provider AI Chat and Hybrid RAG

- **Two Answering Modes**:
  1. *Retrieve local papers with citations*: Queries selected accessible PDFs (or all unlocked papers), fuses Rust HNSW semantic recall with SQLite FTS5 keyword recall via RRF, deduplicates parent paragraphs, and attaches clickable page citations. Invalid citation tags hallucinated by a model are stripped cleanly with a notice rather than dropping the response.
  2. *Direct model chat*: Talks directly to the configured model without retrieving local papers (automatically used and labeled when the library has no searchable documents).
- **Session Organization**: Each conversation independently remembers its provider, model, document scope, mode, and unsent draft. Pin up to 10 conversations (reorderable via drag handle or `ArrowUp`/`ArrowDown` keys), organize chats into collapsible custom groups, search local titles/messages offline, and switch tabs with `Ctrl+Tab` / `Ctrl+Shift+Tab`.
- **Resilient Streaming**: Responses stream over native Tauri Channels and auto-follow only near the bottom of the viewport. Canceling mid-stream leaves no partial turn in history. If a gateway rejects streaming with `400/404/405/406/422/501` or returns a non-SSE body, SmartReader automatically falls back once to a non-streaming request without retrying auth or rate-limit errors.

## Data and Encryption Boundaries

- **Atomic SQLite Storage**: By default, data lives in `smartreader.sqlite3` inside the OS Tauri AppData directory. Managed paper metadata and PDF BLOBs cross native binary IPC and commit in a single SQLite transaction with `revision` conflict protection (never silently overwriting newer edits). Legacy `desktop:` path records retain their identity, bookmarks, and reading positions.
- **Folder Vault Scope**: Category encryption (`PBKDF2-SHA-256` + `AES-256-GCM`) encrypts managed PDF bytes, academic metadata, full-text indexes, reading progress, bookmarks, annotations, and AI chats referencing encrypted papers. Outer manual folder names, provider URLs/models, and unencrypted papers remain visible; original PDFs on disk are untouched.
- **Strict Lock & Isolation Rules**:
  - A paper shares a single encryption state across all category entries and cannot belong to two independent encrypted vaults simultaneously. Moving encrypted folders or moving papers out of an encrypted scope requires explicitly removing encryption first—papers are never silently downgraded to plaintext.
  - Locking a vault closes open tabs, revokes `Blob` URLs, clears byte caches and session-only vectors, cancels/cleans any in-progress notes PDF export, and discards late async reads or AI responses.
  - Note that "local" RAG describes where vectors are stored and searched: when querying an external AI or Embedding provider, relevant text chunks and questions are transmitted to the endpoints you configured. Encrypted papers never write vectors to persistent SQLite tables or remote Milvus collections.

## Architecture and Project Structure

```mermaid
flowchart LR
    subgraph UI["React 18 + TypeScript Workspaces"]
        Home["Home, Library & Taxonomy"]
        Reader["PDF Reader & Dual Compare (pdfjs-dist)"]
        Books["Manuscript Workbench (Milkdown / CodeMirror / Typst WASM)"]
        AI["AI Assistant & Hypergraph (OpenAI-Compatible + Hybrid RAG)"]
    end

    subgraph Core["Tauri v2 Native Core (Rust)"]
        DB[("SQLite + FTS5 (smartreader.sqlite3)")]
        HNSW["Pure Rust HNSW Vector Engine & Cache"]
        FS["Safe File & Notes PDF I/O"]
        HTTP["reqwest + Tokio Streaming HTTP"]
    end

    Disk[("Local Disk (Read-Only PDFs & UTF-8 Books)")]
    Remote["User-Configured AI / Embedding / Milvus APIs"]

    Home <-->|Binary IPC & Revision Check| DB
    Reader <-->|Managed BLOB / Outline / Notes| DB
    Reader -->|Read-Only Open| Disk
    Books <-->|UTF-8 Read/Write & Guard| FS
    FS <--> Disk
    AI <-->|RRF Hybrid Recall| HNSW
    HNSW <--> DB
    AI <-->|Tauri Channel Stream| HTTP
    HTTP <--> Remote
```

```text
.
├── src/
│   ├── account/        # Optional browser sign-in, profile, and device session UI
│   ├── ai/             # OpenAI-compatible client, streaming, conversation groups, hypergraph & hybrid RAG
│   ├── annotations/    # Highlights, underlines, notes, bookmarks, and anchor serialization
│   ├── app/            # Top-level desktop shell (ReaderApp), tab routing, and --sr-* theme tokens
│   ├── cache/          # In-memory PDF byte cache and Blob URL lifecycle management
│   ├── commands/       # Global command registry and keyboard shortcut conflict controller
│   ├── components/     # Shared BookList table, BookListMenu portal menu, and pagination hooks
│   ├── documents/      # Open tabs, reading progress, and navigation history
│   ├── favorites/      # Favorite documents state and batch actions
│   ├── home/           # Dashboard, sidebar navigation, recent/favorite/bookmark workspaces
│   ├── library/        # Managed PDFs, metadata extraction, taxonomy, AES-GCM vaults & notes PDF export
│   ├── manuscripts/    # GitBook / mdBook / Markdown workbench, Milkdown, CodeMirror & Typst/HTML export
│   ├── persistence/    # Typed persistence adapters and debounced writers
│   ├── platform/       # Native file dialogs, directory scanner, drag-and-drop, and Tauri bridges
│   ├── preferences/    # Light / Dark / Eye-Care themes and startup preferences
│   ├── reader/         # Reader workspace, drawers, custom outline editor, and active reading timer
│   ├── search/         # Full-text tokenization and cross-paper inverted search helpers
│   ├── settings/       # Reusable settings primitives, AI provider config, and storage migration UI
│   ├── tags/           # Document and annotation tag management
│   ├── viewer/         # pdfjs-dist isolation bridge, page preview cache, and selection markup menu
│   └── workspaces/     # In-reader comparison, paper picker, annotation and bookmark management
├── src-tauri/src/
│   ├── account/            # Native auth flow and macOS Keychain / in-memory session storage
│   ├── db.rs               # SQLite initialization and incremental migrations (001..013)
│   ├── db/                 # SQLite document and annotation reads, tag projections and row decoding
│   ├── file_commands/      # Read-only PDF operations, directory scans and file manager integration
│   ├── library_storage.rs  # Atomic paper + PDF BLOB transactions and revision enforcement
│   ├── manuscript_files.rs # UTF-8 manuscript I/O, symlink checks, batch save, and export writers
│   ├── notes_export.rs     # Exclusive file creation, chunked notes PDF writing, and failure cleanup
│   ├── ai_http.rs          # Native AI HTTP/SSE channel streaming, cancellation, and error redaction
│   ├── ai_usage.rs         # Local AI request and token usage persistence
│   ├── knowledge_hypergraph.rs # Cross-paper concept hypergraph storage and queries
│   ├── knowledge_vectors.rs    # Scope validation and HNSW + FTS5 RRF hybrid retrieval
│   ├── knowledge_vectors/      # Pure Rust HNSW graph builder, serializer, checksums & 128 MiB cache
│   ├── storage_location/       # Online SQLite backup, verification, and custom path switching
│   ├── file_commands.rs        # Native PDF reading, recursive directory scan, and file inspection
│   └── migrations/             # Append-only SQLite schema migrations
└── scripts/
    ├── build-install-macos.sh  # Local macOS .app build, ad-hoc signing, verification & install
    └── qa/                     # Synthetic PDF generator, mock AI/Milvus server & end-to-end QA scripts
```

## Testing and Verification

### Unit, Type, and Build Checks

```bash
# TypeScript project-references typecheck
bun run typecheck

# Frontend unit & component test suite (Vitest + Testing Library)
bun run test

# Production frontend bundle verification
bun run build

# Check startup dependencies and library operation counts
bun scripts/qa/verify-startup-bundle.ts
bun scripts/qa/verify-architecture.ts

# Rust formatting check
cargo fmt --manifest-path src-tauri/Cargo.toml --check

# Rust native unit & SQLite/HNSW tests
cargo test --manifest-path src-tauri/Cargo.toml
```

### Headless End-to-End and HNSW Benchmarks

SmartReader includes self-contained QA scripts that require **no external AI API keys**:

```bash
# 1. Native SQLite + Rust HNSW + FTS5 + Milvus fixture integration check (no running GUI needed)
bun scripts/qa/verify-knowledge.ts

# 2. Synthetic paper workflow verification (run mock-ai.mjs in a separate terminal first)
python3 scripts/qa/create-papers.py /tmp/smartreader-qa-papers
bun scripts/qa/mock-ai.mjs
# In another terminal:
bun scripts/qa/verify-workflow.ts /tmp/smartreader-qa-papers

# 3. Deterministic HNSW recall, build time, and query latency benchmark
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib benchmark_hnsw -- --ignored --nocapture --test-threads=1
```

### Isolated Desktop GUI Verification

To test desktop UI workflows without touching your personal `com.smartreader.app` database, build an isolated QA app bundle on macOS:

```bash
bunx tauri build --debug --bundles app --config '{"identifier":"com.smartreader.qa20261011","productName":"SmartReader QA"}'
open "src-tauri/target/debug/bundle/macos/SmartReader QA.app"
```

With `bun scripts/qa/mock-ai.mjs` running (override port via `SMARTREADER_QA_PORT`, default `17861`), configure the following mock endpoints in **SmartReader QA** (`qa-only-key` and `qa-cloud-token` are local-only dummy credentials):

| Scenario | Base URL | Model / Token | API Key |
| --- | --- | --- | --- |
| Primary completion | `http://127.0.0.1:17861/v1` | `qa-primary` | `qa-only-key` |
| Standard & streaming chat | `http://127.0.0.1:17861/v1` | `qa-chat` | `qa-only-key` |
| Embedding model | `http://127.0.0.1:17861/v1` | `qa-embedding` | `qa-only-key` |
| Custom path prefix | `http://127.0.0.1:17861/alt/v1` | `qa-secondary` | `qa-only-key` |
| Rate-limit handling | `http://127.0.0.1:17861/v1` | `qa-rate-limit` | `qa-only-key` |
| 5s delay & stream cancel | `http://127.0.0.1:17861/v1` | `qa-slow` | `qa-only-key` |
| Long response auto-scroll | `http://127.0.0.1:17861/v1` | `qa-long` | `qa-only-key` |
| Milvus REST v2 fixture | `http://127.0.0.1:17861/milvus` | Token: `qa-cloud-token` | — |

> [!TIP]
> With the synthetic papers imported, selecting `attention-study.pdf` and asking `What helps retain learned material overnight?` should cite **page 2**, whereas scoping the same question to `education-study.pdf` alone should report no matching passages. Headless scripts verify core logic and native bridges, while real desktop restarts and third-party AI/Milvus credentials must be validated separately.

## Building and Packaging

### macOS DMG (Apple Silicon, Intel, or Universal)

```bash
# Build DMG for the current Mac architecture (output in src-tauri/target/release/bundle/dmg/)
bunx tauri build --bundles dmg

# Build a Universal DMG supporting both Apple Silicon and Intel Macs
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bunx tauri build --target universal-apple-darwin --bundles dmg
```

### In-app updates

Since version 0.3.2, SmartReader checks the latest stable [GitHub Release](https://github.com/AllenDEricDAlexander/SmartReader/releases/latest) once on startup by default. When a newer version is available, a notice appears in the lower-right corner without moving focus. Choose **View update** to review the release notes and package size, or dismiss the notice for this session. Downloads and installation require your confirmation. If the app is up to date, offline or unable to load preferences, startup continues quietly.

To disable future startup checks, turn off **Check for updates on startup** under **Settings → Version information → Software updates** and save. Manual checks are always available from the Home status bar or the same settings page. Use a manual check to upgrade from 0.3.1. Public versions through 0.3.0 require one manual installation. On macOS, choose the DMG for your processor and move SmartReader to Applications before launching it.

You can cancel the download or postpone installation. The app verifies the package size, SHA-256, signature, version and platform before offering **Install and restart**. A verified package stays in memory until you quit. The app saves manuscripts, reading progress and sessions before restarting. Resolve any pending edits or save errors, then retry. A link to the release page is available for manual installation.

### Multi-Platform CI Releases

Keep the dedicated signing key matching the app's public key outside Git, back it up securely and set it as the repository Actions secret `TAURI_SIGNING_PRIVATE_KEY`. Update the application version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`. Refresh [RELEASE_NOTES.md](RELEASE_NOTES.md), run `bun scripts/release/verify-manifest.mjs` and push the commit to the default branch before pushing the matching `vMAJOR.MINOR.PATCH` tag.

The [release workflow](.github/workflows/release.yml) validates the tag and commit, then builds DMGs and update archives for both Mac architectures, Windows x64 NSIS and Linux x64 DEB and RPM packages. The publishing job signs and verifies five update packages, generates `SHA256SUMS` and `latest.json`, then checks the nine uploaded assets against their digests before publishing the draft. Existing releases and drafts are never overwritten. macOS builds use ad hoc code signing and do not include Apple notarization.

## Compatibility and Limits

| Boundary | Supported Scope / Limit |
| --- | --- |
| **Desktop Platforms** | macOS (`arm64`, `x86_64`), Windows (`x86_64`), Linux (`x86_64` `.deb` / `.rpm`) |
| **PDF Import** | Max `128 MiB` per PDF; recursive directory import ignores symlinks; scanned PDFs without a text layer are stored and readable but not OCR-indexed |
| **PDF Editing Scope** | Read-only original PDFs; no PDF page/text mutation, image extraction, OCR, or direct printing |
| **Knowledge Vectors** | Up to `20,000` chunks and `8,388,608` float values per paper (and per private session batch); `128 MiB` resident LRU cache for decoded public HNSW graphs; `120s` chat request timeout |
| **Markdown Manuscripts** | UTF-8 text only; up to `4 MiB` per text file, `2,000` text files / `32 MiB` total per book, `20 MiB` per image, `256 MiB` per export; no symlink traversal, external mdBook preprocessors, or remote image downloads |

## Security

Please **do not** disclose security vulnerabilities in public GitHub Issues. Review our threat model, data boundaries, and private reporting instructions in [SECURITY.md](SECURITY.md).

## FAQ and Troubleshooting

### Why do file import and library storage fail when I open `http://localhost:1420` via `bun run dev`?

`bun run dev` launches only the Vite frontend server in a regular browser tab without the Tauri Rust backend. Always run `bun run tauri` to enable native filesystem dialogs, SQLite storage, and desktop AI HTTP channels.

### CJK characters fail to render or `pdf.worker.min.mjs` is missing after switching branches

Re-sync the local `pdfjs-dist` worker, CMap files, and standard fonts into `public/`:

```bash
bun run postinstall
```

### My chat model works, but "Verify Embedding Model" returns `404` or fails

Many dedicated chat endpoints do not host an `/embeddings` route under the same Base URL. Specify a separate **Embedding Base URL** (and re-enter the corresponding API key) in **Settings → AI Providers**. Leaving the Embedding model empty keeps offline FTS5 full-text search active.

### SmartReader refuses to open after migrating storage to an external drive that is unplugged

When you migrate storage in **Settings → Cache**, `storage-location.json` in the default AppData directory points to the migrated folder. SmartReader deliberately refuses to silently initialize an empty database when the target drive is unavailable—reconnect the drive and relaunch, or migrate back via **Restore Default Location** before disconnecting or downgrading.

## Roadmap

- [x] Local SQLite research library with SHA-256 deduplication and FTS5 CJK/English search
- [x] Non-destructive PDF annotations, custom PDF outline editor, dual-PDF comparison, and notes PDF export
- [x] Folder-level `AES-256-GCM` encryption with immediate lock cleanup
- [x] Pure Rust HNSW + FTS5 hybrid RAG, Milvus REST v2 vector mode, and knowledge hypergraph
- [x] Offline GitBook / mdBook / Markdown workbench with Typst WASM PDF and single-file HTML export
- [x] Automated macOS, Windows, and Linux release pipeline (`v0.3.0`)
- [ ] Optional OCR pipeline for scanned PDFs lacking embedded text layers
- [ ] Cross-device encrypted synchronization on top of the `LibraryStorage` revision boundary

## Design and Validation Docs

- [Architecture, performance measurements and verification (Chinese)](docs/SmartReader-架构与性能.md)
- [Research Library & AI Implementation Plan](docs/superpowers/plans/2026-10-11-research-library-ai.md)
- [Desktop Research Feature Validation Report](docs/superpowers/reports/2026-10-11-desktop-research-validation.md)
- [Knowledge Base Semantic Search Plan](docs/superpowers/plans/2026-10-13-knowledge-vectors.md)
- [Knowledge Base Validation Report](docs/superpowers/reports/2026-10-13-knowledge-validation.md)
- [Original PDF Reader Design Spec](docs/superpowers/specs/2026-06-15-smartreader-pdf-reader-design.md)
- [Original PDF Reader Implementation Plan](docs/superpowers/plans/2026-06-15-smartreader-pdf-reader.md)
- [PDF Core Completion Plan](docs/superpowers/plans/2026-06-16-smartreader-pdf-core-completion.md)

## Contributing

Issues and Pull Requests are welcome! Before opening a large Pull Request, please open an Issue to align on scope and review [CONTRIBUTING.md](CONTRIBUTING.md) for environment setup, architectural invariants, three-theme UI conventions, and verification commands.

## Maintainers and Acknowledgments

### Maintainers

- [@AllenDEricDAlexander](https://github.com/AllenDEricDAlexander) — Project creator & maintainer

### Acknowledgments

Built on top of open-source foundations including [Tauri](https://tauri.app/), [PDF.js](https://mozilla.github.io/pdf.js/), [SQLite](https://www.sqlite.org/) / [rusqlite](https://github.com/rusqlite/rusqlite), [Milkdown](https://milkdown.dev/), [CodeMirror 6](https://codemirror.net/), and [Typst](https://typst.app/).

## License

SmartReader source code is licensed under the [MIT License](LICENSE).

Bundled offline fonts retain their respective upstream open licenses (distributed under `licenses/` in packaged builds):

- **Noto Sans SC** ([`OFL-NotoSansSC.txt`](src/library/assets/OFL-NotoSansSC.txt)) — SIL Open Font License 1.1
- **JetBrains Mono** ([`OFL-JetBrainsMono.txt`](src/manuscripts/pdf/assets/OFL-JetBrainsMono.txt)) — SIL Open Font License 1.1
- **New Computer Modern Math** ([`NOTICE-NewCM.txt`](src/manuscripts/pdf/assets/NOTICE-NewCM.txt)) — GUST Font License

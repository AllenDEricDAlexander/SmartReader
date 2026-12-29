# Contributing to SmartReader

English | [简体中文](#贡献指南)

Thank you for your interest in contributing to SmartReader! This guide explains how to report issues, set up a local development environment, follow architectural and data-safety invariants, and verify changes before opening a Pull Request.

## Ways to Contribute

- **Bug reports**: Open an issue on [GitHub Issues](https://github.com/AllenDEricDAlexander/SmartReader/issues) with your OS, SmartReader version, reproduction steps, and expected vs. actual behavior. **Scrub all API keys, vault passwords, personal file paths, and private paper excerpts before posting.**
- **Feature proposals**: Open an issue first to align on scope, local-first data boundaries, and UI behavior before writing large patches.
- **Security vulnerabilities**: Do **not** open a public issue. Follow [SECURITY.md](SECURITY.md) to report privately.
- **Code & documentation**: Submit focused Pull Requests with automated tests and synchronized documentation.

## Development Setup

### Prerequisites

| Tool | Required Version | Notes |
| --- | --- | --- |
| Bun | `1.4+` (CI uses `1.4.5`) | Exclusive frontend package manager and test runner (`bun.lock`) |
| Rust | Stable (`2021` edition) | Install via `rustup`; compiles `src-tauri/` native backend |
| Tauri v2 OS deps | Platform-specific | macOS: Xcode Command Line Tools; Windows: MSVC Build Tools + WebView2; Ubuntu/Debian: see Linux packages below |
| Python 3 | `3.9+` (optional) | Only needed for `scripts/qa/create-papers.py` synthetic PDF generation |

On Ubuntu/Debian Linux, install the native WebKitGTK and packaging dependencies required by Tauri v2:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev \
  librsvg2-dev patchelf rpm
```

### Bootstrap & Run

```bash
git clone https://github.com/AllenDEricDAlexander/SmartReader.git
cd SmartReader
bun install
bun run tauri
```

- `bun install` runs `postinstall` to copy `pdfjs-dist` worker, CMaps, and standard fonts into `public/` for offline CJK PDF rendering. If `public/` assets are missing after switching branches, run `bun run postinstall`.
- **Use Bun exclusively**: Do not commit `package-lock.json`, `pnpm-lock.yaml`, or `yarn.lock`.
- `bun run dev` starts only the Vite browser shell (`http://localhost:1420`) without native filesystem access, SQLite storage, or desktop AI HTTP channels. Always verify desktop behavior with `bun run tauri`.

## Architectural & Code Guardrails

All contributions must preserve SmartReader's five core data-safety invariants and UI reuse rules:

1. **Never modify original PDFs or silently overwrite exports**: Custom outlines, highlights, underlines, bookmarks, and notes live in SmartReader's database. Exported JSON, notes PDFs, and manuscript PDFs/HTML must exclusively create new files.
2. **Preserve SQLite atomicity and `revision` checks**: Managed paper updates and PDF blobs commit in a single SQLite transaction (`src/library/` and `src-tauri/src/library_storage.rs`). On `revision` conflicts, retain user edits and prompt to refresh or retry; keep legacy `desktop:` path records backward-compatible. Never edit already-released SQL files under `src-tauri/src/migrations/`—only append new numbered migrations.
3. **Uphold folder encryption & immediate lock cleanup**: Locking an encrypted folder (`PBKDF2-SHA-256` + `AES-256-GCM`), removing encryption, or forgetting a key must immediately close affected tabs, revoke `BlobUrlCache` URLs, clear `PdfByteCache` bytes and session vectors, and drop stale in-flight PDF reads, index jobs, or AI responses. Encrypted papers must never enter persistent public vector tables or Milvus.
4. **Isolate Markdown manuscripts & prevent external overwrite**: `src/manuscripts/` reads and writes plain UTF-8 files directly in the user-selected folder without following symlinks, enforcing file/book size limits, and blocking auto-save when external disk changes are detected.
5. **Credential & error sanitization**: Never log, assert, or render API keys, unlock passwords, session tokens, or raw upstream AI server error texts (which may echo paper excerpts). Changing Chat or Embedding Base URL must clear previously stored credentials.
6. **Frontend reuse, themes & dependency discipline**:
   - Reuse existing shared primitives (`BookList` / `BookListMenu`, `SettingsPrimitives`, `LibraryDialog` / `BookDialog` / `HomeActionNotice`, `ReaderDrawer`, `SelectionMarkupMenu`) instead of building duplicate tables, menus, modals, or drawers.
   - Style exclusively with `--sr-*` CSS tokens from `src/app/styles.css` so **Light (`light`)**, **Dark (`dark`)**, and **Eye-Care (`eye-care`)** themes stay consistent. Keep `@ant-design/x` and `antd` scoped strictly to `src/ai/` views.
   - Do not add new runtime or UI dependencies to `package.json` without prior discussion in an Issue.
   - Maintain strict TypeScript safety (avoid `any`, `@ts-ignore`, and empty `catch` blocks) and keyboard accessibility (`Tab` focus trapping, `Escape` close with IME composition protection, `aria-label` on icon-only `lucide-react` buttons).

## Verification Requirements

Run the checks matching the scope of your changes before submitting a Pull Request:

| Scope | Required Commands |
| --- | --- |
| Frontend (`src/`) | `bun run typecheck && bun run test` (run `bunx vitest run <path>` for targeted iteration; add `bun run build` if touching build config, workers, dynamic imports, or PDF viewer assets) |
| Native Rust / SQLite / HNSW / HTTP (`src-tauri/`) | `cargo fmt --manifest-path src-tauri/Cargo.toml --check && cargo test --manifest-path src-tauri/Cargo.toml` |
| End-to-end library, encryption & hybrid RAG | `bun scripts/qa/verify-knowledge.ts`; or start `bun scripts/qa/mock-ai.mjs` and run `bun scripts/qa/verify-workflow.ts` |
| Documentation (`*.md`) | `git diff --check`, verify relative links/anchors, and sync `README.md` (`en-US`) with `README.zh-CN.md` (`zh-CN`) for user-facing changes |

In your Pull Request description, clearly distinguish **automated checks passed** (typecheck, unit tests, production build) from **real Tauri desktop GUI verification** (`bun run tauri` or isolated `SmartReader QA.app`).

## Commit & Pull Request Checklist

We follow [Conventional Commits](https://www.conventionalcommits.org/) (for example: `feat(reader): ...`, `fix(library): ...`, `docs(readme): ...`, `ci(release): ...`).

Before opening a Pull Request, confirm:

- [ ] Code passes `bun run typecheck`, relevant `vitest` / `cargo test` suites, and `git diff --check`.
- [ ] User-visible behaviors and async edge cases are covered by tests (prefer `getByRole` / accessible names in Testing Library).
- [ ] Light, Dark, and Eye-Care themes and keyboard focus paths work for any UI change.
- [ ] No secrets, personal paths, or real paper excerpts appear in code, tests, logs, or screenshots.
- [ ] User-facing changes are reflected in both `README.md` and `README.zh-CN.md`.

By contributing to SmartReader, you agree that your contributions will be licensed under the [MIT License](LICENSE).

---

## 贡献指南

[English](#contributing-to-smartreader) | 简体中文

感谢你关注并参与 SmartReader 的开发与完善！本指南说明如何反馈问题、搭建本地开发环境、遵守核心架构与数据安全边界，以及在提交 Pull Request 前完成分层验证。

### 参与方式

- **反馈缺陷（Bug Report）**：在 [GitHub Issues](https://github.com/AllenDEricDAlexander/SmartReader/issues) 提交操作系统、应用版本、复现步骤以及预期/实际表现。**发布前请务必移除 API Key、加密密码、个人路径及论文正文等敏感信息。**
- **功能建议（Feature Request）**：涉及较大交互、存储或架构改动前，请先通过 Issue 讨论范围与本地优先边界。
- **安全漏洞**：**请勿在公开 Issue 中提交**，请按 [SECURITY.md](SECURITY.md#安全策略) 私密报告。
- **代码与文档贡献**：提交职责单一的 Pull Request，补充对应自动化测试并同步更新文档。

### 开发环境搭建

#### 环境要求

| 工具 | 版本要求 | 说明 |
| --- | --- | --- |
| Bun | `1.4+`（CI 使用 `1.4.5`） | 前端唯一包管理器与测试运行器（锁定文件为 `bun.lock`） |
| Rust | Stable（`2021` edition） | 通过 `rustup` 安装，编译 `src-tauri/` 原生层 |
| Tauri v2 系统依赖 | 随平台而定 | macOS：Xcode Command Line Tools；Windows：MSVC Build Tools + WebView2；Ubuntu/Debian：见上方 Linux 依赖安装命令 |
| Python 3 | `3.9+`（可选） | 仅运行 `scripts/qa/create-papers.py` 生成合成测试 PDF 时需要 |

#### 安装与启动

```bash
git clone https://github.com/AllenDEricDAlexander/SmartReader.git
cd SmartReader
bun install
bun run tauri
```

- `bun install` 会自动执行 `postinstall`，将 `pdfjs-dist` 的 worker、CMap 与标准字体复制到 `public/` 以支持离线中文 PDF 渲染；切换分支后若缺失资源可手动执行 `bun run postinstall`。
- **统一使用 Bun**：禁止混用 `npm` / `pnpm` / `yarn` 生成额外锁文件。
- `bun run dev` 仅启动 Vite 浏览器开发壳（`http://localhost:1420`），不包含原生文件访问、SQLite 文献库与桌面 AI HTTP 通道；验证桌面功能请使用 `bun run tauri`。

### 核心架构与代码护栏

所有代码变更必须遵守以下五条数据安全红线与前端复用规范：

1. **原始文件只读与防静默覆盖**：自定义目录、高亮、下划线、书签与笔记均由 SmartReader 独立存储，严禁修改磁盘上的原始 PDF；批注 JSON、笔记汇总 PDF 与书稿 PDF/HTML 导出只能创建新文件，不得静默覆盖已有文件。
2. **SQLite 事务原子性与 `revision` 校验**：受管文献与 PDF BLOB 在同一 SQLite 事务内提交并核对 `revision`（`src/library/` 与 `src-tauri/src/library_storage.rs`），冲突时必须保留用户输入并提示刷新或重试，同时保持旧版 `desktop:` 路径文档兼容。`src-tauri/src/migrations/` 下只允许新增编号迁移脚本，禁止修改已发布的历史迁移文件。
3. **文件夹加密与锁定即刻清理**：触发加密文件夹（`PBKDF2-SHA-256` + `AES-256-GCM`）锁定、解除加密或忘记密钥时，必须立即关闭相关标签页、撤销 `BlobUrlCache` URL、清空 `PdfByteCache` 内存字节与会话内私有向量，并丢弃迟到的 PDF 读取、索引或 AI 响应。加密文献严禁写入公开向量表或远端 Milvus。
4. **书稿独立存储与防外部改动覆盖**：`src/manuscripts/` 直接读写所选目录中的 UTF-8 普通文件，不跟随符号链接，遵守文件与整书大小上限，并在检测到外部磁盘变更时阻止自动保存覆盖。
5. **凭据与隐私脱敏**：代码、日志、UI 报错与测试断言中严禁输出 API Key、解锁密码、会话令牌或可能回显论文摘录的服务端原始报错文本；修改聊天或 Embedding 服务地址时必须清除已保存的旧凭据。
6. **前端组件复用、三套主题与依赖约束**：
   - 优先复用现有公共组件（`BookList` / `BookListMenu`、`SettingsPrimitives`、`LibraryDialog` / `BookDialog` / `HomeActionNotice`、`ReaderDrawer`、`SelectionMarkupMenu`），避免重复造轮子。
   - 颜色、边框、背景与阴影统一使用 `src/app/styles.css` 中的 `--sr-*` 变量，同时适配 **亮色（`light`）、暗色（`dark`）、护眼色（`eye-care`）** 三套主题；`@ant-design/x` 与 `antd` 仅限在 `src/ai/` 对话视图内局部使用。
   - 未经提前讨论确认，不得修改 `package.json` 引入新运行时或 UI 库依赖。
   - 保持严格 TypeScript 类型安全（禁止无故使用 `any`、`@ts-ignore` 或空 `catch`）与键盘无障碍支持（弹窗 `Tab` 焦点循环、兼容中文输入法组合态的 `Escape` 关闭、纯图标按钮准确设置 `aria-label`）。

### 提交前分层验证

请按本次实际改动范围执行对应验证命令：

| 改动范围 | 必跑命令 |
| --- | --- |
| 前端组件、状态与样式（`src/`） | `bun run typecheck && bun run test`（单模块调试可先跑 `bunx vitest run <路径>`；涉及构建产物、Worker、动态导入或 PDF 资源时加跑 `bun run build`） |
| Rust 原生命令、SQLite、HNSW 与桌面 HTTP（`src-tauri/`） | `cargo fmt --manifest-path src-tauri/Cargo.toml --check && cargo test --manifest-path src-tauri/Cargo.toml` |
| 文献导入、加密锁定与知识库混合检索串联 | `bun scripts/qa/verify-knowledge.ts`；或启动 `bun scripts/qa/mock-ai.mjs` 后执行 `bun scripts/qa/verify-workflow.ts` |
| 文档变更（`*.md`） | `git diff --check`，核对相对链接与锚点有效性；涉及用户可见行为变更时同步更新 `README.md` 与 `README.zh-CN.md` |

在 Pull Request 说明中，请明确区分**类型检查/单测/构建通过**与**真实 Tauri 桌面端 GUI 验收**（`bun run tauri` 或独立标识的 `SmartReader QA.app`），两者不能互相替代。

### 提交规范与 PR 检查清单

提交信息请遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 规范（如 `feat(reader): ...`、`fix(library): ...`、`docs(readme): ...`、`ci(release): ...`）。

提交 Pull Request 前请确认：

- [ ] 已通过 `bun run typecheck`、关联的 `vitest` / `cargo test` 测试及 `git diff --check`；
- [ ] 新增或修改的用户可见行为与异步竞态已补充测试；
- [ ] UI 改动已在亮色、暗色、护眼色三套主题及键盘焦点路径下核查；
- [ ] 代码、测试、日志与截图中不包含任何密钥、个人路径或真实论文敏感摘录；
- [ ] 对外行为、命令、配置或限制变化已同步至 `README.md`（英文）与 `README.zh-CN.md`（简体中文）。

向 SmartReader 提交贡献即表示你同意所提交的内容按 [MIT License](LICENSE) 授权开源。

# Security Policy

English | [简体中文](#安全策略)

SmartReader is a local-first desktop research PDF reader and Markdown manuscript workbench. Protecting local research papers, encrypted vaults, and user-configured AI credentials is a core engineering requirement.

## Supported Versions

Security fixes are released on the latest minor release series.

| Version | Supported | Notes |
| --- | --- | --- |
| `0.3.x` | Yes | Current active desktop release series |
| `< 0.3.0` | No | Please upgrade to the latest `0.3.x` release |

## Reporting a Vulnerability

> [!IMPORTANT]
> **Do not report security vulnerabilities in public GitHub Issues, Discussions, or Pull Requests.**

Please report suspected vulnerabilities privately through **[GitHub Private Vulnerability Reporting (Security Advisories)](https://github.com/AllenDEricDAlexander/SmartReader/security/advisories/new)**.

When submitting a report, please include:

1. **Affected version and platform** (for example, `v0.3.0` on macOS arm64, Windows x64, or Linux x64).
2. **Affected subsystem** (`src-tauri/` native commands, SQLite storage, folder encryption, PDF/manuscript file I/O, or AI/Milvus HTTP transport).
3. **Minimal reproduction steps** or proof-of-concept using synthetic PDFs/files.
4. **Impact assessment** (data exposure, encryption bypass, path traversal, arbitrary file overwrite, credential leak, etc.).

**Before sending a report, redact all real API keys, vault passwords, session tokens, personal filesystem paths, and private paper contents.**

### Disclosure Timeline

- **Initial acknowledgment**: Within 72 hours of receiving a complete report.
- **Triage and remediation plan**: Within 7 days for confirmed vulnerabilities.
- **Patch and coordinated disclosure**: Once a fix is verified and published in a new release, we will coordinate advisory publication and credit reporters (unless anonymity is requested).

## Security Boundaries & Threat Model

Understanding SmartReader's explicit security boundaries helps distinguish intended local-first trade-offs from vulnerabilities:

- **Read-only original files & safe exports**: SmartReader never modifies or encrypts original PDFs on disk. Annotation JSON exports, notes summary PDFs, and manuscript PDF/HTML exports create new files exclusively, refuse silent overwrites, and do not follow symlinks during directory import or manuscript read/write.
- **Folder encryption scope (`PBKDF2-SHA-256` + `AES-256-GCM`)**: Encrypting a category protects managed PDF blobs, academic metadata, full-text index entries, reading states, bookmarks, annotations, and AI conversations referencing those papers. **It does not encrypt the entire `smartreader.sqlite3` database file**—outer category names, unencrypted papers, and provider base URLs/model lists remain readable by processes running under your OS user account.
- **Immediate lock cleanup**: Locking an encrypted folder, removing encryption, or forgetting a key immediately closes affected tabs, revokes `Blob` URLs, clears in-memory PDF byte caches and private session vectors, and discards late in-flight PDF reads, indexing tasks, or AI responses. Encrypted papers are never persisted to public vector tables or uploaded to remote Milvus collections.
- **AI credentials & upstream privacy**:
  - API keys default to **Session only** (cleared on exit). **Remember on this device** writes the key in plaintext to the local SQLite file (avoid on shared computers); **Encrypted** protects the key with an 8+ character password. Changing the Chat or Embedding Base URL automatically clears saved credentials so keys are never sent to a new host unintentionally.
  - Raw upstream AI provider error bodies are omitted from chat history and UI error notices because third-party gateways may echo paper excerpts or headers; provider diagnostics are shown only in explicit connection/embedding test requests that carry no document content.
  - Optional account sign-in stores refresh tokens in macOS Keychain on macOS and in process memory only on Windows and Linux.
- **Out of scope**:
  - Malware or attackers already executing code with your local OS user privileges while vaults or local keys are unlocked.
  - Data retention or transport security of third-party HTTP(S) AI providers or Milvus servers explicitly configured by the user.
  - Standard macOS Gatekeeper prompts on ad-hoc signed builds that are not signed with an Apple Developer ID certificate.

---

## 安全策略

[English](#security-policy) | 简体中文

SmartReader 是一款本地优先的桌面科研文献阅读器与 Markdown 书稿工作台。保护本机科研文献、加密分类文件夹以及用户配置的 AI 凭据是项目的核心安全边界。

### 支持版本

安全修复仅针对当前最新的次版本系列发布：

| 版本 | 是否支持 | 说明 |
| --- | --- | --- |
| `0.3.x` | 支持 | 当前维护的桌面端版本系列 |
| `< 0.3.0` | 不支持 | 请升级至最新的 `0.3.x` 版本 |

### 报告安全漏洞

> [!IMPORTANT]
> **请勿在公开的 GitHub Issues、Discussions 或 Pull Requests 中披露安全漏洞。**

请通过 **[GitHub 私密漏洞报告（Security Advisories）](https://github.com/AllenDEricDAlexander/SmartReader/security/advisories/new)** 私密提交安全问题。

报告中建议包含以下信息：

1. **受影响的版本与操作系统平台**（如 `v0.3.0` / macOS arm64、Windows x64、Linux x64）；
2. **受影响模块**（`src-tauri/` 原生命令、SQLite 存储、分类加密、PDF/书稿文件读写或 AI/Milvus HTTP 通道）；
3. **最小复现步骤**或基于合成测试文件的验证方法；
4. **影响范围评估**（敏感数据泄露、加密绕过、路径穿越、任意文件覆盖、凭据泄露等）。

**提交报告前，请务必移除真实的 API Key、加密密码、会话令牌、个人磁盘路径与私有论文内容。**

#### 响应与披露流程

- **初步确认**：收到完整报告后 72 小时内确认；
- **评估与修复计划**：确认漏洞后 7 天内给出修复方案与排期；
- **补丁发布与协同披露**：修复版本发布后协同公开安全公告，并按报告者意愿致谢。

### 安全边界与威胁模型说明

在评估潜在问题时，请参考 SmartReader 的既有安全设计边界：

- **原始文件只读与导出防覆盖**：SmartReader 绝不修改或加密磁盘上的原始 PDF；批注 JSON、笔记汇总 PDF 与书稿 PDF/HTML 导出均以独占方式创建新文件，禁止静默覆盖已有文件，目录扫描与书稿读写不跟随符号链接。
- **文件夹级加密范围（`PBKDF2-SHA-256` + `AES-256-GCM`）**：加密分类保护库内受管 PDF、论文元数据、全文索引、阅读状态、书签、批注以及关联的 AI 会话记录，**并非对整个 `smartreader.sqlite3` 数据库文件做全库加密**；手工分类名称、未加密文献以及 AI 厂商地址/模型清单对当前操作系统用户下的本地进程仍可见。
- **锁定即刻清理**：锁定加密文件夹、解除加密或忘记密钥时，应用会立即关闭涉及该文献的阅读标签页、撤销 `Blob` URL、清空内存 PDF 字节缓存与会话内私有向量，并丢弃迟到的读取、索引或 AI 响应。加密文献绝不写入持久化公开向量表或远端 Milvus。
- **AI 凭据与上游隐私隔离**：
  - API Key 默认**仅本次会话**保存；**在本机记住**会将明文写入本机 SQLite（共用电脑不建议使用）；**加密保存**使用至少 8 位密码保护。变更聊天或 Embedding 服务地址时会自动清除旧凭据，防止密钥被带往新地址。
  - 对话界面与日志不会输出服务端原始报错正文（第三方网关可能回显论文摘录），原始错误仅在不含文献内容的“验证连接 / 验证向量模型”中展示。
  - 可选登录在 macOS 上使用系统钥匙串保存刷新令牌，在 Windows 与 Linux 上仅保存在当前进程内存中。
- **非漏洞范畴（Out of Scope）**：
  - 本地操作系统当前用户会话已被恶意程序控制时，对已解锁内存或本机明文配置的文件级读取；
  - 用户自行配置的第三方 AI 接口或 Milvus 服务端自身的数据留存与传输策略；
  - 未使用 Apple Developer ID 公证的临时签名（ad-hoc）macOS 安装包首次打开时的系统 Gatekeeper 提示。

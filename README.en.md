<div align="center">

<img src="assets/paperprism.png" width="88" alt="PaperPrism Logo" />

# PaperPrism

**Refract research papers into interactive architecture flowcharts, verified claims, multimodal Q&A, and rich reading notes**

[![简体中文](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-64748b?style=flat-square&labelColor=334155)](./README.md)
[![English](https://img.shields.io/badge/Language-English-4f46e5?style=flat-square&labelColor=1e293b)](./README.en.md)
[![日本語](https://img.shields.io/badge/%E8%A8%80%E8%AA%9E-%E6%97%A5%E6%9C%AC%E8%AA%9E-64748b?style=flat-square&labelColor=334155)](./README.ja.md)

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?style=flat-square&labelColor=334155)
![Frontend](https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-087EA4?style=flat-square&logo=react&logoColor=61DAFB&labelColor=334155)
![Backend](https://img.shields.io/badge/Backend-FastAPI%20%2B%20PyMuPDF-009688?style=flat-square&logo=fastapi&logoColor=white&labelColor=334155)
![Packaging](https://img.shields.io/badge/Packaging-Inno%20Setup%20%2B%20WebView2-6366f1?style=flat-square&labelColor=334155)
![Privacy](https://img.shields.io/badge/Privacy-Local--First%20%2B%20DPAPI-059669?style=flat-square&labelColor=334155)

[简体中文](./README.md) · [English](./README.en.md) · [日本語](./README.ja.md)

</div>

---

**PaperPrism** is a **local-first desktop workbench for deep academic paper reading** built for researchers across AI/CS, biomedical sciences, physics/chemistry/materials, engineering, and economics/social sciences. Drop in local PDFs or paste an arXiv / DOI / PubMed / bioRxiv URL to refract dense manuscripts into **interactive method flowcharts**, **source-anchored claim & ablation verification**, **full-paper multimodal Q&A**, and **native PDF highlights & notes** — with 1-click exports to Obsidian Markdown, BibTeX, and high-res SVG/PNG diagrams.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/workspace-overview.jpg" alt="PaperPrism Three-Pane Reading Workspace and Terminology Drawer" width="100%" />
      <br />
      <sub><b>Three-Pane Reading Workspace</b>: Native PDF viewer, quick summary, method flowchart, and terminology/symbol drawer</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/flowchart-expanded.jpg" alt="Expanded Interactive Method Flowchart" width="100%" />
      <br />
      <sub><b>Expanded Method Flowchart</b>: Inspect sub-modules, tensor shapes, equation anchors, and residual/loss signal flows</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/source-anchoring.jpg" alt="Claim & Ablation Verification with PDF Source Anchoring" width="100%" />
      <br />
      <sub><b>Source-Anchored Verification</b>: Click any claim or ablation evidence to jump directly to and underline the exact PDF passage</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/multimodal-qa.jpg" alt="Full-Paper Multimodal AI Q&A" width="100%" />
      <br />
      <sub><b>Full-Paper Multimodal Q&A</b>: Context-aware suggested questions on equations/tables with direct PDF region capture</sub>
    </td>
  </tr>
</table>

---

## Key Features

### 1. Structured Reading & Interactive Method Flowchart
- **Macro / Detail 1-Click Toggle**: Collapse complex pipelines into high-level stage blocks or expand all sub-modules at once; switch seamlessly between Left-to-Right (LR) and Top-to-Bottom (TB) layouts with auto-wrapping and density presets.
- **Publication-Ready Exports**: Export clean vector **SVG** or crisp **2x PNG** architecture diagrams directly for lab meetings, notes, and slides.
- **Domain Presets & Survey Mode**: Tailored extraction prompts across disciplines plus a dedicated **Survey Mode** that generates taxonomy flowcharts, survey insights, and a horizontal method-family comparison table.
- **Targeted AI Revision & Undo**: Fix individual sections (flowchart, summary, claims, glossary) via natural-language instructions with 1-click undo — no need to re-run the entire paper.

### 2. Anti-Hallucination Claim & Evidence Verification
- **Precision PDF Source Anchoring**: Click any flowchart node, innovation claim, ablation evidence, or chat citation to smoothly scroll the PDF and highlight the exact passage with a crisp yellow underline.
- **Verified vs. Unverified Audit**: Separates claims backed by quantitative ablation/control evidence from unverified assertions so you can spot methodological gaps quickly.
- **Glossary & Math Symbols Drawer**: Organizes domain terms and mathematical notations into dual tabs. Clicking a term quietly expands its plain-English & in-context meaning without hijacking your PDF scroll position (with an explicit manual jump button when you want to locate its first definition) plus 1-click AI term supplementation.

### 3. Full-Paper Context + Multimodal AI Q&A
- **Full-Paper Visibility**: Feeds the ordered full paper text (up to **200,000 characters** verbatim, with stratified full-page coverage for ultra-long theses) so the AI reads late-stage experiments, tables, and appendices reliably.
- **Image Input & PDF Region Snip**: Paste screenshots directly with `Ctrl+V`, upload up to 4 images per message, or **drag-select any PDF figure, table, or complex formula directly from the canvas into Paper Chat**.
- **Smart Non-Vision Model Warning**: Automatically detects whether the active model supports vision. If you attach an image while using a text-only model (e.g., `deepseek-chat`, `deepseek-reasoner`), PaperPrism warns you immediately with a 1-click shortcut to switch to a multimodal model (Gemini, DeepSeek V4.1 Flash, GPT-4o, Claude, etc.).
- **Academic Markdown & LaTeX Rendering**: Full Markdown support (tiered headings, tables, blockquotes, nested lists, copyable code blocks), extended KaTeX academic macros (`\bm`, `\indep`, `\argmax`, `\argmin`, `\mathbbm`, etc.), clickable `P.N` inline page chips, live elapsed timer while thinking, and complete LaTeX-rendered follow-up questions.

### 4. Immersive PDF Reader & Annotation System
- **Distraction-Free Controls**: Editable page-number jump with viewport scroll sync, 1-click collapsible PDF pane and collapsible summary banner, and automatic per-paper persistence of your last-read page and layout preferences.
- **De-Overlapped Translucent Highlights**: 4 soft highlighter colors (yellow, green, blue, pink) with vertical de-overlapping and boundary-clip repair so body text remains razor-sharp.
- **Non-Occluding Margin Note Icons + Quick-Edit Popover**: Note icons anchor cleanly in the outer page margin (never covering words), can be toggled visible/hidden with one click, and open an inline floating quick-edit card without leaving your active right-hand tab.
- **Annotations Panel & Markdown Export**: Filter, search, edit, and jump across all highlights and page-level notes; Obsidian-friendly Markdown exports automatically include YAML frontmatter, BibTeX citations, and all user annotations.

### 5. Paper Library & Folder Organization
- **Multi-Source Import & Concurrent Analysis**: Drag-and-drop multiple PDFs anywhere on the window or import via arXiv / DOI / PubMed / bioRxiv / direct PDF URL. Analyze multiple papers concurrently in the background without interrupting reading; includes scanned-PDF vision reading and pre-analysis token/cost estimates for long papers.
- **Single-Level Folders & Bulk Actions**: Organize papers with custom folders in the sidebar, **drag-and-drop cards straight into folders**, filter by folder inside the in-reader History drawer, and bulk-move or bulk-delete with multi-select mode.
- **3 Zero-Key Interdisciplinary Demos**: Try complete interactive workbenches (AI architecture, clinical RCT, and economics causal inference) right out of the box with no API key required.

### 6. Local-First Architecture & Security Hardening
- **Multi-Provider BYOK + Windows DPAPI Encryption**: Works with Google Gemini, DeepSeek, and any OpenAI-compatible endpoint (GLM, Qwen, OpenRouter, SiliconFlow, Ollama, etc.). On Windows desktop, API keys are encrypted per-user via native Win32 DPAPI (`secrets.dpapi`) — never written in plaintext to WebView storage or backend databases.
- **Unified 4-Tab Settings Center**: Fixed-size, zero-jump modal uniting **Models & API**, **Reading & Parsing**, **Flowchart & View**, and **Usage & Stats**.
- **Strict Data Isolation & Privacy Gate**: Ships with fail-closed `scripts/privacy_gate.py` to block `.env`, `*.dpapi`, local SQLite databases, logs, and personal paths from ever leaking into git commits or release builds.

---

## Quick Start

### Option 1: Standard Windows Installer (Recommended — No Python / Node Needed)

1. Download **`PaperPrism-v<version>-win64-setup.exe`** from GitHub Releases and follow the standard installer wizard (per-user install by default, no admin UAC prompt required). Launch directly from the Desktop or Start Menu shortcut.
   - Powered by an **officially PSF-signed Embeddable Python runtime + WebView2**, launching via signed `pythonw.exe` to avoid antivirus heuristic scan delays commonly triggered by unsigned PyInstaller binaries.
2. For a portable no-install setup, download **`PaperPrism-v<version>-win64-standalone.zip`**, extract it, and run `.\create_shortcut.ps1` to create a Desktop shortcut:

```powershell
.\create_shortcut.ps1                  # Auto-detect (prefers signed runtime\pythonw.exe, falls back to source)
.\create_shortcut.ps1 -Mode Standalone # Force bundled standalone runtime
.\create_shortcut.ps1 -Mode Source     # Force backend\.venv\Scripts\pythonw.exe
```

> Automatically verifies Edge WebView2 Runtime (falling back cleanly to Microsoft Edge App mode if absent), enforces single-instance window focus, and binds stable local ports `[8765, 8766, 8767]`.

### Option 2: Developer Mode (Hot-Reload Frontend & Backend)

Prerequisites: **Python 3.10+** and **Node.js 18+**. Run from the project root:

```powershell
.\start.ps1
```

- Automatically bootstraps `backend\.venv` and `frontend\node_modules`, then launches FastAPI (`http://127.0.0.1:8000`) and Vite (`http://localhost:5173`) in a single managed window. Press `Ctrl+C` to cleanly terminate all child processes.
- Optional flags: `.\start.ps1 -NoBrowser`, `.\start.ps1 -BackendOnly`, `.\start.ps1 -FrontendOnly`.

---

## Keyboard Shortcuts

| Shortcut | Scope | Action |
|---|---|---|
| `Ctrl + B` | Reading Workbench | Collapse / expand left PDF pane |
| `Alt + 1` / `Alt + 2` / `Alt + 3` | Reading Workbench | Switch between Structured Reading / Paper Chat / Annotations |
| `←` / `→` or `PageUp` / `PageDown` | Reading Workbench (non-input) | Previous / next PDF page |
| `Ctrl + F` | PDF Viewer | In-document full-text search |
| `Ctrl + K` | Home Library | Focus global library search |
| `Ctrl + V` | Paper Chat Composer | Paste clipboard screenshot directly into chat |
| `Enter` / `Shift + Enter` | Paper Chat Composer | Send message / insert newline |
| `Esc` | Modals / Popovers / Fullscreen | Close active dialog/popover or exit fullscreen graph |

---

## Configuring API Keys

### Method A: In-App Settings Center (Recommended — BYOK + DPAPI)
Open **Settings** → **Models & API** in the top-right bar. Each provider saves its own API key, model, and reasoning effort independently:
- **Google Gemini**: Get an API key at [Google AI Studio](https://aistudio.google.com/apikey) (native multimodal vision support).
- **DeepSeek**: Create an API key on the [DeepSeek Platform](https://platform.deepseek.com/api_keys) (supports live balance & spend tracking).
- **Custom OpenAI-Compatible**: Enter Base URL & API key (GLM, Qwen, OpenRouter, SiliconFlow, Ollama, etc.) and click **Refresh Models**.

### Method B: `.env` Fallback
Create `.env` in your user data directory (`%LOCALAPPDATA%\PaperPrism\.env`; dev mode also reads `backend\.env`) based on `backend/.env.example`:

```env
GEMINI_API_KEY=your_gemini_api_key
DEEPSEEK_API_KEY=your_deepseek_api_key
```

---

## Tech Stack & Project Structure

| Layer | Technologies |
|---|---|
| Frontend | React 19 · TypeScript · Vite · Tailwind CSS · Lucide Icons |
| PDF, Math & Graphs | PDF.js v4 (`pdfjs-dist`) · KaTeX · React Flow (`@xyflow/react`) + Dagre |
| Backend | Python 3.10+ · FastAPI · Uvicorn · PyMuPDF (`fitz`) · SQLite (WAL) · OpenAI SDK / HTTPX |
| Desktop & Packaging | pywebview (Edge WebView2) · Win32 DPAPI & Clipboard Bridge · PyInstaller (`paperprism.spec`) |

```text
PaperPrism/
├── desktop_app.py              # Windows desktop entry (embedded Uvicorn + WebView2 + DPAPI bridge)
├── paperprism.spec             # PyInstaller standalone bundle specification
├── start.ps1                   # Single-window dev runner (FastAPI + Vite hot-reload)
├── create_shortcut.ps1         # Windows Desktop shortcut generator
├── backend/
│   ├── main.py                 # FastAPI endpoints (ingest, SSE analysis, multimodal chat, annotations, folders)
│   ├── runtime_paths.py        # Isolated user-data paths + automatic legacy PaperLens migration
│   ├── schemas.py              # Pydantic request/response schemas
│   ├── parsers/                # PyMuPDF block, table, coordinate, and figure extraction
│   ├── pipeline/               # Multi-disciplinary prompts, 2-stage SSE analysis, full-text chat & revisions
│   ├── services/               # Unified LLM client, arXiv/DOI importer, built-in demos, error diagnostics
│   ├── storage/db.py           # SQLite persistence (papers, chat sessions, annotations, folders)
│   └── tests/                  # pytest backend & API test suite
├── frontend/
│   ├── src/
│   │   ├── App.tsx             # Resizable 3-pane workbench shell
│   │   ├── components/         # PdfViewer, ArchGraph, PaperChatPanel, AnnotationPanel, SettingsModal, HomePage
│   │   ├── lib/                # API client, settings & migration, Markdown/SVG/PNG exporters, domain profiles
│   │   └── utils/              # PDF TextLayer selection repair & coordinate matching
├── installer/
│   └── paperprism.iss          # Inno Setup 6 standard Windows installer script (PSF-signed Embeddable Python)
└── scripts/
    ├── build_installer.ps1     # Recommended: build signed Embeddable runtime + Windows Setup EXE + privacy & smoke checks
    ├── build_release.ps1       # Legacy: PyInstaller packaging script
    ├── build_portable_source.ps1 # Build clean portable source archive
    ├── install_and_run.ps1     # One-click setup & launch for source bundle recipients
    └── privacy_gate.py         # Fail-closed git & release privacy verification gate
```

---

## User Data Isolation & Seamless Migration

All runtime data (`papers.db`, `secrets.dpapi`, `pdfs/`, `figures/`, `webview_storage/`, `logs/`) is isolated outside the application directory:

1. **Environment override**: `PAPERPRISM_DATA_DIR` (backward-compatible with `PAPERLENS_DATA_DIR` / `PAPER_APP_DATA_DIR`)
2. **Portable mode**: Set `PAPERPRISM_PORTABLE=1` or place an empty `portable.flag` beside `PaperPrism.exe` to store data in `<app_dir>\.paperprism_user_data`
3. **Standard default**: `%LOCALAPPDATA%\PaperPrism` on Windows (`~/.local/share/PaperPrism` elsewhere)

> **Upgrading from PaperLens**: On first launch, if `%LOCALAPPDATA%\PaperPrism\papers.db` does not exist yet and a legacy `%LOCALAPPDATA%\PaperLens` directory is found, PaperPrism automatically and **non-destructively copies** your library, PDFs, notes, chat history, and encrypted secrets — and migrates frontend `paperlens_*` localStorage keys seamlessly without deleting the legacy folder.

---

## Build, Tests & Privacy Gate

### Type-Check, Frontend Build & Backend Tests

```powershell
# Frontend type-check & production build
cd frontend
npx tsc --noEmit
npm run build
cd ..

# Full backend pytest suite
backend\.venv\Scripts\python.exe -m pytest backend/tests -v
```

### Building the Windows Installer & Release Verification

Prerequisite: **Inno Setup 6** (`winget install JRSoftware.InnoSetup`).

```powershell
# Option A (Recommended): Build signed Embeddable runtime + Windows Setup EXE + portable ZIP + privacy & smoke checks
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Version 1.4.0

# Skip frontend rebuild when frontend/dist is already up to date
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Version 1.4.0 -SkipFrontendBuild

# Option B: Clean portable source bundle
powershell -ExecutionPolicy Bypass -File scripts\build_portable_source.ps1
```

Before committing or pushing, run the repository privacy check:

```powershell
backend\.venv\Scripts\python.exe scripts\privacy_gate.py --mode git
```

---

## Roadmap, Contributing & License

- **Roadmap**:
  - [ ] Multi-paper comparative Q&A & automated literature matrix generation
  - [ ] Two-way Zotero / BibTeX library sync
  - [ ] Native macOS & Linux desktop packaging
- **Contributing**: Issues and Pull Requests are warmly welcome! Please verify `npx tsc --noEmit`, `pytest backend/tests`, and `privacy_gate.py --mode git` pass before submitting. When cloning from GitHub, update your remote URL if the repository has been renamed to `PaperPrism`.
- **License**: Please refer to the `LICENSE` file in the repository root.

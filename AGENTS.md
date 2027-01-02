# AGENTS.md — PaperPrism

本地优先（Local-First）学术论文精读桌面工作台，将 PDF 拆解为交互方法图谱、实证溯源、多模态 AI 追问与阅读批注。

## 技术栈
- **前端**：React 19 + TypeScript + Vite + Tailwind CSS + PDF.js (`pdfjs-dist`) + React Flow (`@xyflow/react`) + KaTeX
- **后端**：FastAPI + PyMuPDF + SQLite（桌面壳为 PyWebView / WebView2）

## 核心目录职责
- `frontend/src/components/`：UI 组件（PDF 阅读器、方法图谱、首页、追问面板、批注、设置弹窗、术语抽屉等）
- `frontend/src/lib/`：前端工具与 API 封装（`api.ts`、`settings.ts`、`theme.ts`、`domainProfiles.ts`、Markdown/图谱导出）
- `backend/main.py`：FastAPI 入口、路由定义、静态资源与启动生命周期
- `backend/pipeline/`：论文解析与抽取管线（`extractor.py`、`prompts.py`、`domain_profiles.py`）
- `backend/services/`：外部服务与领域逻辑（`llm_client.py`、`arxiv_service.py`、`paper_importer.py`、`demo_paper.py`、`diagnostics.py`）
- `backend/storage/db.py`：SQLite 数据模型与持久化读写
- `scripts/`：打包发布、安装运行与隐私门禁脚本（含 `privacy_gate.py`）

## 超大文件提醒（修改时请局部读取，避免整文件加载）
- 前端：`PdfViewer.tsx` (~3779 行)、`App.tsx` (~3607 行)、`HomePage.tsx` (~2977 行)、`PaperChatPanel.tsx` (~2617 行)、`SettingsModal.tsx` (~2169 行)、`pdfTextMatch.ts` (~1545 行)
- 后端与桌面壳：`extractor.py` (~4021 行)、`db.py` (~1878 行)、`llm_client.py` (~1590 行)、`desktop_app.py` (~1256 行)

## 常用验证命令
- **前端类型检查、单测与构建**：
  ```powershell
  cd frontend; npx tsc --noEmit; npm test; npm run build
  ```
- **后端测试**：
  ```powershell
  backend\.venv\Scripts\python.exe -m pytest backend/tests -v
  ```
- **隐私门禁（提交前必跑）**：
  ```powershell
  backend\.venv\Scripts\python.exe scripts\privacy_gate.py --mode git
  ```

## 提交禁忌（严禁入库）
- `.env`（仅允许 `.env.example` 模板）
- `*.dpapi`（如 `secrets.dpapi`）
- `backend/data/`（本地数据库与运行时数据）
- `logs/`（运行与调试日志）

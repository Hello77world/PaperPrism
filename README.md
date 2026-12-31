<div align="center">

<img src="assets/paperprism.png" width="88" alt="PaperPrism Logo" />

# PaperPrism

**像棱镜一样，将学术论文折射为结构化方法图谱、实证溯源、多模态追问与阅读批注**

[![简体中文](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-4f46e5?style=flat-square&labelColor=1e293b)](./README.md)
[![English](https://img.shields.io/badge/Language-English-64748b?style=flat-square&labelColor=334155)](./README.en.md)
[![日本語](https://img.shields.io/badge/%E8%A8%80%E8%AA%9E-%E6%97%A5%E6%9C%AC%E8%AA%9E-64748b?style=flat-square&labelColor=334155)](./README.ja.md)

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?style=flat-square&labelColor=334155)
![Frontend](https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-087EA4?style=flat-square&logo=react&logoColor=61DAFB&labelColor=334155)
![Backend](https://img.shields.io/badge/Backend-FastAPI%20%2B%20PyMuPDF-009688?style=flat-square&logo=fastapi&logoColor=white&labelColor=334155)
![Packaging](https://img.shields.io/badge/Packaging-Inno%20Setup%20%2B%20WebView2-6366f1?style=flat-square&labelColor=334155)
![Privacy](https://img.shields.io/badge/Privacy-Local--First%20%2B%20DPAPI-059669?style=flat-square&labelColor=334155)

[简体中文](./README.md) · [English](./README.en.md) · [日本語](./README.ja.md)

</div>

---

**PaperPrism** 是一款面向多学科研究者（人工智能 / 计算机系统 / 生物医学 / 理化材料 / 工程 / 经管社科）的 **本地优先（Local-First）学术论文精读桌面工作台**。拖入本地 PDF 或粘贴 arXiv / DOI / PubMed / bioRxiv 链接，即可将冗长论文拆解为 **可交互方法流程图**、**带原文坐标溯源的创新与证据核验**、**全论文多模态 AI 追问** 以及 **原生 PDF 荧光批注与笔记系统**，并一键导出 Obsidian Markdown、BibTeX 与高清矢量图。

---

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/workspace-overview.jpg" alt="PaperPrism 三栏精读工作台与术语抽屉" width="100%" />
      <br />
      <sub><b>三栏精读工作台</b>：原生 PDF 渲染、速览摘要、方法图谱与右侧术语/数学符号抽屉</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/flowchart-expanded.jpg" alt="全展开交互方法流程图" width="100%" />
      <br />
      <sub><b>全展开方法图谱</b>：逐层展示子模块、张量维度、公式编号与残差/损失信号流</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/source-anchoring.jpg" alt="创新声称与消融证据原文黄线溯源" width="100%" />
      <br />
      <sub><b>实证核验与原文黄线溯源</b>：点击声称或消融证据，自动定位并黄线标出 PDF 原文句段</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/multimodal-qa.jpg" alt="全论文多模态 AI 追问与截图提问" width="100%" />
      <br />
      <sub><b>全论文多模态追问</b>：结合公式与实验表格自动生成推荐追问，支持 PDF 框选截图直发</sub>
    </td>
  </tr>
</table>

---

## 核心特性

### 1. 结构化精读与交互方法图谱
- **宏观 / 细节一键切换**：支持将复杂架构折叠为清晰阶段大块，或一键展开全部子模块；支持横向（LR）/ 纵向（TB）布局切换、长链自动折行与紧凑密度调节。
- **高清矢量与位图导出**：支持一键导出高清 **SVG** 与 **2x PNG** 方法图谱，直接用于组会汇报、论文笔记与演示文稿。
- **跨学科预设与综述模式**：内置多学科解析预设与专属 **综述模式（Survey Mode）**，自动生成分类脉络、综述洞察与主流方法族横向对比表。
- **AI 局部纠错与撤销**：发现图谱、摘要、核验或术语细节有误时，可针对单个模块发起局部修正，支持一步撤销，无需整篇重跑。

### 2. 声称与证据原文溯源（抗幻觉核验）
- **原文精准黄线定位**：点击任意图谱节点、创新声称、消融证据或问答引用，自动平滑滚动左侧 PDF 并以柔和黄色下划线精准标出对应原文句段。
- **实证 / 待核验双态审稿**：自动区分「有实验/消融定量支撑」与「缺少独立对照/待核验」的作者声称，帮助快速识别论文薄弱点。
- **术语与数学符号抽屉**：按「关键术语」与「数学符号」分类沉淀论文核心概念；点击条目静默展开通俗释义与本文语境作用（不打断阅读位置），需要时再手动点击「跳到原文」；支持一键 AI 补漏术语。

### 3. 全论文上下文 + 多模态 AI 追问
- **全文直读上下文**：后端自动按页序注入完整论文正文（最高 **20 万字符** 原文直读，超长文档自动启用全页均衡覆盖），确保回答涵盖靠后页面的实验、表格与附录。
- **图片提问 + PDF 框选截图直发**：支持在追问输入框直接 `Ctrl+V` 粘贴截图、上传图片（最多 4 张），更可在 PDF 阅读器中 **直接框选图表 / 复杂公式截图并发送给 AI 解析**。
- **非视觉模型智能提醒**：自动识别当前模型视觉能力；使用纯文本模型（如 `deepseek-chat`、`deepseek-reasoner`）附带图片时，即时弹出清晰提醒并支持一键跳转切换至多模态模型（如 Gemini、DeepSeek V4.1 Flash、GPT-4o / Claude 等）。
- **学术级排版与 KaTeX 公式渲染**：原生支持完整 Markdown（分层标题、表格、引用块、嵌套列表、可复制代码块）、扩展学术 KaTeX 宏（`\bm`、`\indep`、`\argmax`、`\argmin`、`\mathbbm` 等）、点击式 `P.N` 页码锚点、实时等待计时与不截断的 LaTeX 推荐追问。

### 4. 沉浸式 PDF 阅读与批注笔记
- **精准阅读控制**：支持可编辑页码直跳与滚动页码同步、一键折叠 PDF 栏（全宽精读右侧分析）与速览摘要条，且自动记忆每篇论文的上次阅读页码与面板展开状态。
- **柔和防重叠 4 色荧光高亮**：支持黄 / 绿 / 蓝 / 粉 4 色划词高亮与笔记，自动消除跨行高亮重叠与截词问题，保持原文清晰锐利。
- **页边不遮字笔记图标 + 原地浮卡编辑**：笔记图标锚定在页面外侧页边距（绝不遮挡正文），支持一键隐藏/显示；点击即可弹出轻量浮卡查看或修改笔记，无需切换右侧 Tab。
- **批注笔记面板与学术导出**：统一按页归档、筛选、搜索和编辑所有批注与页级笔记；导出 Obsidian 友好 Markdown 笔记时自动附带 YAML Frontmatter、BibTeX 引用及全部个人批注。

### 5. 论文库与文件夹管理
- **多源导入与多篇并发解析**：支持全窗口多选拖拽本地 PDF，或通过 arXiv / DOI / PubMed / bioRxiv / 直链 URL 导入；支持多篇论文后台并发解析，切换阅读互不中断；支持扫描版 PDF 视觉直读与长论文解析前费用估算。
- **一级文件夹与批量整理**：侧栏支持自定义文件夹分类、**直接拖拽论文卡片归档到文件夹**、卡片快捷移动以及多选批量移动 / 删除；阅读中也可在「历史」抽屉按文件夹快速切论文。
- **3 篇免 Key 跨学科示例**：无需配置任何 API Key 即可零门槛体验 AI 架构、生物医学临床对照与经管因果实证三类完整精读工作台。

### 6. 本地优先与企业级隐私加固
- **多厂商 BYOK + Windows DPAPI 加密**：原生支持 Google Gemini、DeepSeek 与自定义 OpenAI 兼容接口（GLM / Qwen / OpenRouter / Ollama 等）。桌面端通过 Windows 原生 `CryptProtectData` 将 API Key 加密写入 `secrets.dpapi`（绑定当前系统账户，WebView 缓存无明文密钥）。
- **4-Tab 统一设置中心**：采用固定尺寸无跳动窗口，集中管理「模型与 API」「阅读与解析」「流程图与视图」「消耗与统计」。
- **严格数据隔离与发布隐私门禁**：内置 Fail-Closed 隐私检测脚本 `scripts/privacy_gate.py`，拦截任何 `.env`、`*.dpapi`、本地数据库、日志与个人路径进入仓库或发行包。

---

## 快速开始

### 方式 1：Windows 标准安装程序（推荐，免安装 Python / Node）

1. 前往 GitHub Releases 下载 Windows 安装程序 **`PaperPrism-v<version>-win64-setup.exe`**，双击按向导完成安装（默认安装至当前用户目录，无需管理员权限），即可从桌面或开始菜单一键启动。
   - 底层基于 **Python Software Foundation 官方数字签名的 Embeddable Python + WebView2**，日常启动直接调用官方签名 `pythonw.exe`，显著避免未签名 PyInstaller 打包文件被卡巴斯基 / Defender 等杀软反复深度扫描导致的启动转圈。
2. 如需免安装便携版，也可下载 **`PaperPrism-v<version>-win64-standalone.zip`** 解压后运行 `.\create_shortcut.ps1` 生成桌面快捷方式：

```powershell
.\create_shortcut.ps1                  # 自动识别（优先内置签名 runtime\pythonw.exe，其次源码环境）
.\create_shortcut.ps1 -Mode Standalone # 强制指向独立运行时
.\create_shortcut.ps1 -Mode Source     # 强制指向 backend\.venv\Scripts\pythonw.exe
```

> 桌面端内置 WebView2 运行时检测（缺失时自动回退 Microsoft Edge App 模式）、单实例窗口唤醒与固定优先端口 `[8765, 8766, 8767]`。

### 方式 2：开发者模式（前后端热重载）

前置依赖：**Python 3.10+** 与 **Node.js 18+**。在项目根目录运行：

```powershell
.\start.ps1
```

- 自动初始化虚拟环境与依赖，在单窗口下同时拉起 FastAPI 后端（`http://127.0.0.1:8000`）与 Vite 前端（`http://localhost:5173`），按 `Ctrl+C` 一键回收所有子进程。
- 可选参数：
  - `.\start.ps1 -NoBrowser`（不自动打开浏览器）
  - `.\start.ps1 -BackendOnly`（仅启动后端）
  - `.\start.ps1 -FrontendOnly`（仅启动前端）

---

## 快捷键一览

| 快捷键 | 作用域 | 功能 |
|---|---|---|
| `Ctrl + B` | 精读工作台 | 一键隐藏 / 展开左侧 PDF 栏 |
| `Alt + 1` / `Alt + 2` / `Alt + 3` | 精读工作台 | 快速切换「结构化精读」/「论文追问」/「批注笔记」 |
| `←` / `→` 或 `PageUp` / `PageDown` | 精读工作台（非输入态） | PDF 上一页 / 下一页翻页 |
| `Ctrl + F` | PDF 阅读器 | 打开 PDF 全文关键词搜索 |
| `Ctrl + K` | 论文库首页 | 快速聚焦全局搜索框 |
| `Ctrl + V` | 论文追问输入框 | 直接粘贴剪贴板图片随问题发送 |
| `Enter` / `Shift + Enter` | 论文追问输入框 | 发送问题 / 换行 |
| `Esc` | 全局弹窗 / 浮层 / 全屏图谱 | 关闭当前弹窗、浮层或退出全屏 |

---

## 配置 API Key（二选一）

### 方式 A：软件内「设置中心」（推荐，BYOK + DPAPI 本机加密）
点击右上角 **设置** → **模型与 API**，每个厂商独立保存自己的 Key 与模型，来回切换永不丢失：
- **Google Gemini**：前往 [Google AI Studio](https://aistudio.google.com/apikey) 申请 Key（原生支持多模态图像与扫描版直读）。
- **DeepSeek**：前往 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 创建 Key（支持实时账户余额与实扣查询）。
- **自定义 OpenAI 兼容接口**：填入 Base URL 与 Key（兼容智谱 GLM / Qwen / OpenRouter / SiliconFlow / Ollama），点击「刷新列表」自动拉取可用模型。

### 方式 B：`.env` 环境变量兜底
在用户数据目录（`%LOCALAPPDATA%\PaperPrism\.env`，开发模式也兼容 `backend\.env`）参考 `backend/.env.example` 配置：

```env
GEMINI_API_KEY=your_gemini_api_key
DEEPSEEK_API_KEY=your_deepseek_api_key
```

---

## 技术栈与项目结构

| 层级 | 技术选型 |
|---|---|
| 前端界面 | React 19 · TypeScript · Vite · Tailwind CSS · Lucide Icons |
| PDF 与公式 / 图谱 | PDF.js v4 (`pdfjs-dist`) · KaTeX · React Flow (`@xyflow/react`) + Dagre |
| 后端服务 | Python 3.10+ · FastAPI · Uvicorn · PyMuPDF (`fitz`) · SQLite (WAL) · OpenAI SDK / HTTPX |
| 桌面容器与打包 | pywebview (Edge WebView2) · Windows DPAPI / Win32 剪贴板桥接 · PyInstaller (`paperprism.spec`) |

```text
PaperPrism/
├── desktop_app.py              # Windows 桌面端入口（内嵌 Uvicorn + WebView2 + DPAPI 桥接）
├── paperprism.spec             # PyInstaller 独立可执行文件打包配置
├── start.ps1                   # 开发者模式一键启动脚本（前后端热重载）
├── create_shortcut.ps1         # 自动生成 Windows 桌面快捷方式
├── backend/
│   ├── main.py                 # FastAPI 路由（上传、流式解析、多模态追问、批注、文件夹、静态托管）
│   ├── runtime_paths.py        # 用户数据隔离路径与旧版 PaperLens 自动无损迁移
│   ├── schemas.py              # Pydantic 请求/响应模型定义
│   ├── parsers/                # PyMuPDF 文本/表格/坐标/截图提取引擎
│   ├── pipeline/               # 多学科 Prompt、两阶段流式解析、全文追问与局部纠错管线
│   ├── services/               # 统一多厂商 LLM 客户端、arXiv/DOI 导入、内置示例、诊断分类
│   ├── storage/db.py           # SQLite 持久化（论文、对话会话、批注、文件夹）
│   └── tests/                  # pytest 后端与 API 自动化测试套件
├── frontend/
│   ├── src/
│   │   ├── App.tsx             # 三栏可调工作台与全局状态协调
│   │   ├── components/         # PdfViewer、ArchGraph、PaperChatPanel、AnnotationPanel、SettingsModal、HomePage 等
│   │   ├── lib/                # API 客户端、本地设置与迁移、Markdown/SVG/PNG 导出、学科配置
│   │   └── utils/              # PDF TextLayer 精准选区修复与坐标匹配
├── installer/
│   └── paperprism.iss          # Inno Setup 6 标准安装程序脚本（PSF 签名嵌入式运行时）
└── scripts/
    ├── build_installer.ps1     # 推荐：一键构建签名嵌入式运行时 + Inno Setup 安装程序 + 隐私门禁与冒烟测试
    ├── build_release.ps1       # 备用：PyInstaller 打包脚本
    ├── build_portable_source.ps1 # 构建纯净精简源码分发包
    ├── install_and_run.ps1     # 源码包一键环境初始化与启动
    └── privacy_gate.py         # Fail-Closed 仓库与发行产物隐私安全门禁
```

---

## 数据目录与旧版无损迁移

PaperPrism 严格将全部运行期数据（`papers.db`、`secrets.dpapi`、`pdfs/`、`figures/`、`webview_storage/`、`logs/`）隔离在用户数据目录，程序安装目录始终保持只读零污染：

1. **环境变量优先**：`PAPERPRISM_DATA_DIR`（向下兼容 `PAPERLENS_DATA_DIR` / `PAPER_APP_DATA_DIR`）
2. **便携隔离模式**：设置 `PAPERPRISM_PORTABLE=1` 或在程序同级目录放置空文件 `portable.flag`，数据将保存在 `<程序目录>\.paperprism_user_data`
3. **默认标准路径**：Windows 为 `%LOCALAPPDATA%\PaperPrism`（其他系统为 `~/.local/share/PaperPrism`）

> **旧版 PaperLens 用户无损升级**：首次启动 PaperPrism 时，若新目录尚无 `papers.db` 且检测到旧版 `%LOCALAPPDATA%\PaperLens`，程序会自动**安全复制**已有论文库、PDF、批注、对话记录与配置至新目录，并自动迁移前端 `paperlens_*` 本地偏好设置，绝不删除原 `PaperLens` 目录。

---

## 构建、测试与隐私门禁

### 运行前端构建与后端测试

```powershell
# 前端类型检查与生产构建
cd frontend
npx tsc --noEmit
npm run build
cd ..

# 后端全量测试
backend\.venv\Scripts\python.exe -m pytest backend/tests -v
```

### 打包 Windows 标准安装程序与隐私验证

前置依赖：**Inno Setup 6**（可通过 `winget install JRSoftware.InnoSetup` 一键安装）。

```powershell
# 方式 A（推荐）：一键构建官方签名嵌入式运行时 + Inno Setup 安装程序 + 便携 ZIP + 隐私门禁与隔离冒烟测试
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Version 1.4.0

# 仅前端无改动时可跳过 npm run build 加速打包
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Version 1.4.0 -SkipFrontendBuild

# 方式 B：构建纯净精简源码分发包
powershell -ExecutionPolicy Bypass -File scripts\build_portable_source.ps1
```

提交代码前，推荐运行仓库隐私自检：

```powershell
backend\.venv\Scripts\python.exe scripts\privacy_gate.py --mode git
```

---

## 路线图与参与贡献

- **路线图**：
  - [ ] 多论文跨文献对比问答与综述矩阵生成
  - [ ] Zotero / BibTeX 文献库双向同步
  - [ ] macOS / Linux 原生桌面打包支持
- **参与贡献**：欢迎提交 Issue 与 Pull Request！提交前请确保 `npx tsc --noEmit`、`pytest backend/tests` 与 `privacy_gate.py --mode git` 全部通过。若您在 GitHub 克隆本项目，请使用重命名后的仓库名称 `PaperPrism`。
- **许可证**：请参阅项目仓库中的许可协议说明（或按仓库根目录 `LICENSE` 文件为准）。

# PaperLens — 多学科论文结构化精读工作台 (V1.2)

一款面向多学科研究者（机器学习 / 计算机系统 / 生物医学 / 物理数学 / 交叉学科）的本地桌面端论文精读工作台：上传 PDF 或输入 arXiv 链接，一键生成 **PDF 原文精准高亮联动**、**渐进式分组交互架构图 / 流程图**、**审稿级创新点与实验证据核验** 以及 **论文专有术语与数学符号抽屉**，支持导出 Markdown 笔记与高清 PNG/SVG 架构图。

---

## V1.2 核心特性

- **原生 Windows 桌面应用（零黑框一键启动 & 5 项桌面端加固）**：
  - 支持全局划词复制（`text_select=True`）与原生「另存为」文件对话框导出 Markdown / PNG / SVG。
  - 启动前自动检测 Windows 注册表 WebView2 Runtime，未安装时自动切换 Microsoft Edge App 模式，彻底杜绝 IE11 白屏降级。
  - Windows Named Mutex 单实例互斥 + 窗口唤醒，固定优先端口 `[8765, 8766, 8767]` 保持本地配置 origin 稳定。
  - 内置日志自动轮转（5MB × 3）与敏感信息脱敏过滤（自动掩码 API Key、Bearer Token 与用户目录路径）。
- **严格用户数据隔离（应用目录零写入）**：
  - 全部运行期数据（`papers.db`、`pdfs/`、`figures/`、`webview_storage/`、`edge_app_profile/`、`logs/`）统一隔离保存在用户数据目录，软件安装/解压目录保持只读零污染：
    1. 环境变量优先：`PAPERLENS_DATA_DIR`（兼容 `PAPER_APP_DATA_DIR`）；
    2. 便携隔离模式：设置 `PAPERLENS_PORTABLE=1` 或在程序目录放置空文件 `portable.flag`，数据将保存在 `<程序目录>/.paperlens_user_data`；
    3. 默认标准模式：Windows 下为 `%LOCALAPPDATA%\PaperLens`（非 Windows 回退 `~/.local/share/PaperLens`）。
  - 冻结态 `.exe` 仅读取 `<用户数据目录>/.env`，绝不从软件安装目录读取任何 `.env`。
  - 源码开发机首次升级 V1.2 时，若旧 `backend/data/papers.db` 存在且新目录尚无数据库，将自动安全复制迁移一次，无需重新导入论文。
- **零门槛内置示例体验**：首页点击「体验内置示例论文（免 API Key）」，无需配置任何 Key 即可完整体验 PDF 坐标回跳高亮、交互式架构图、消融核验与术语抽屉。
- **多模型 BYOK（按厂商保存配置 + `.env` 兜底）**：
  - 支持 **Google Gemini**（多模态视觉增强）、**DeepSeek**（模型列表 + 余额与实扣统计）与 **自定义 OpenAI 兼容接口（GLM / Qwen / OpenRouter 等）**。
  - API Key 仅保存在本机，后端绝不落盘；支持随时停止解析与 Stage 1 断点续传。

---

## 桌面软件启动（推荐）

### 方式 1：直接双击桌面图标 / `PaperLens.exe`
- **独立免安装包**：解压后直接双击 `PaperLens.exe`，或运行 `.\create_shortcut.ps1` 生成桌面快捷方式。
- **源码环境 / 精简源码分发包**：在目录中执行 `.\create_shortcut.ps1` 生成桌面 **`PaperLens`** 快捷方式后双击启动（内置服务优先运行在 `http://127.0.0.1:8765`）。

`create_shortcut.ps1` 自动识别运行形态，也支持显式指定模式：

```powershell
.\create_shortcut.ps1                  # 自动识别（优先 PaperLens.exe，其次 backend\.venv）
.\create_shortcut.ps1 -Mode Standalone # 强制指向 dist\PaperLens\PaperLens.exe
.\create_shortcut.ps1 -Mode Source     # 强制指向 backend\.venv\Scripts\pythonw.exe
```

> 默认日志保存在 `%LOCALAPPDATA%\PaperLens\logs\desktop.log`，本地数据库与缓存保存在 `%LOCALAPPDATA%\PaperLens\`。

---

## 开发者模式启动（前后端热重载）

在项目根目录执行：

```powershell
.\start.ps1
```

- 单窗口托管模式：后台拉起 FastAPI（`http://127.0.0.1:8000`）与 Vite（`http://localhost:5173`），按 `Ctrl+C` 一键回收全部进程。
- 可选参数：`.\start.ps1 -NoBrowser`、`.\start.ps1 -BackendOnly`、`.\start.ps1 -FrontendOnly`。
- 修改前端后如需更新桌面端静态资源，请在 `frontend/` 目录执行 `npm run build`。

---

## 隐私门禁与双形态安全打包（V1.2）

V1.2 内置 Fail-Closed 隐私与隔离门禁 `scripts/privacy_gate.py`，强制拦截任何 `.env`、SQLite 数据库、WebView 缓存、日志、API Key 与个人绝对路径泄漏：

```powershell
# 1. 扫描 Git 追踪文件（提交前自检）
backend\.venv\Scripts\python.exe scripts\privacy_gate.py --mode git

# 2. 扫描打包产物目录或 ZIP 压缩包
backend\.venv\Scripts\python.exe scripts\privacy_gate.py --mode release release\PaperLens-v1.2-source-bundle.zip

# 3. 隔离启动冒烟校验（验证无环境 Key 泄漏 + 发行目录零写入）
backend\.venv\Scripts\python.exe scripts\privacy_gate.py --smoke-test release\PaperLens-v1.2-source-bundle.zip
```

### 形态 A：Windows 独立免安装 `.exe` 分发包（无需对方安装 Python / Node）

```powershell
# 若尚未安装 PyInstaller，可附加 -InstallPyInstaller 自动安装
powershell -ExecutionPolicy Bypass -File scripts\build_release.ps1 -InstallPyInstaller
```

产物输出到 `release\PaperLens-v1.2-win64-standalone.zip` 与 `release\SHA256SUMS.txt`；打包完成后自动执行 `privacy_gate.py --mode release` 与 `--smoke-test`，任意失败将立即删除产物并中止。

### 形态 B：精简纯净源码分发包（体积小、含预构建前端，对方一键初始化）

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build_portable_source.ps1
```

- 仅白名单复制纯净源码、`frontend/dist` 与 `assets/`，绝不包含 `.venv`、`node_modules`、`backend/data`、`logs`、`.env`。
- 产物输出到 `release\PaperLens-v1.2-source-bundle.zip` 与 `release\SHA256SUMS.txt`。
- **接收者使用方式**：解压后只需安装 Python 3.10+，右键以 PowerShell 运行（或在终端执行）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install_and_run.ps1 -CreateShortcut
# 如需数据随目录便携隔离，可附加 -Portable 参数
```

---

## 配置 API Key（二选一）

### 方式 A：软件右上角「模型设置」直接填写（推荐，BYOK）
- **Gemini API**：前往 [Google AI Studio](https://aistudio.google.com/apikey) 申请 API Key。
- **DeepSeek API**：前往 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 创建 API Key。
- **自定义接口**：填写 Base URL、API Key 后点击「获取模型列表」即可选用。

### 方式 B：`.env` 环境变量兜底
在用户数据目录（如 `%LOCALAPPDATA%\PaperLens\.env`；开发态也兼容 `backend\.env`）中参考 `backend/.env.example` 填写：

```env
GEMINI_API_KEY=你的_Gemini_API_Key
DEEPSEEK_API_KEY=你的_DeepSeek_API_Key
```

---

## 运行后端测试

```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests -v
```

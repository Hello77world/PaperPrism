# PaperLens — 深度学习论文结构化精读工作台 (V1)

一款面向深度学习研究者的桌面端论文精读工作台：上传 PDF 或输入 arXiv 链接，一键生成 **PDF 原文精准高亮联动**、**渐进式分组交互架构图**、**审稿级创新点与消融证据核验** 以及 **论文专有术语与数学符号抽屉**，支持导出 Markdown 笔记与高清架构图。

## 核心特性

- **原生 Windows 桌面应用（零黑框一键启动）**：双击桌面 **`PaperLens`** 图标直接打开独立桌面软件窗口（基于 Edge WebView2），关闭窗口自动退出后台服务，不留孤儿进程。
- **零门槛内置示例体验**：首页点击「体验内置示例论文（免 API Key）」，无需配置任何 Key 即可完整体验 PDF 坐标回跳高亮、渐进式交互架构图、消融核验与术语抽屉。
- **多模型 BYOK（按厂商永久保存配置 + `.env` 兜底）**：
  - **Google Gemini API**：支持多模态视觉增强（自动将架构图与 Method 页以高清图送入模型）、实时拉取模型列表与思考强度调节。
  - **DeepSeek API**：支持实时拉取模型列表、官方账户余额查询与解析前后余额实扣统计。
  - **自定义 OpenAI 兼容接口（智谱 GLM / Qwen / OpenRouter 等）**：针对 GLM-4.5/4.6/4.7/5.x 精准映射思考开关与档位，流式心跳防卡死。
  - API Key 仅保存在本地，后端绝不落盘；支持随时「停止解析」与 Stage 1 断点续传。
- **本地 SQLite 缓存与 SHA-256 去重**：重复导入同一篇 PDF 秒开，支持随时强制重新解析与架构图局部微调。

---

## 桌面软件启动（推荐）

### 1. 直接双击桌面图标
项目已在 Windows 桌面创建 **`PaperLens`** 快捷方式（`PaperLens.lnk`），直接双击即可静默启动桌面软件（无黑色命令行窗口，内置服务默认运行在 `http://127.0.0.1:8765`）。

### 2. 重新生成桌面快捷方式
如需在桌面重新生成或修复快捷方式，在项目根目录执行：

```powershell
.\create_shortcut.ps1
```

如果修改过前端代码，请先在 `frontend` 目录下重新构建生产静态资源：

```powershell
cd frontend
npm run build
```

> 运行日志保存在 `logs\desktop.log`，本地数据与缓存保存在 `backend\data\`。

---

## 开发者模式启动（前后端热重载）

在项目根目录执行：

```powershell
.\start.ps1
```

- 采用单窗口托管模式：后台拉起 FastAPI（`http://127.0.0.1:8000`）与 Vite（`http://localhost:5173`），按 `Ctrl+C` 一键回收全部进程。
- 可选参数：`.\start.ps1 -NoBrowser`、`.\start.ps1 -BackendOnly`、`.\start.ps1 -FrontendOnly`。

---

## 配置 API Key（二选一）

### 方式 A：软件右上角「模型设置」直接填写（推荐，BYOK）
- **Gemini API**：前往 [Google AI Studio](https://aistudio.google.com/apikey) 申请 API Key（与网页版 Gemini Pro 订阅独立）。
- **DeepSeek API**：前往 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 创建 API Key。
- **自定义接口**：填写 Base URL、API Key 后点击「获取模型列表」即可选用。

### 方式 B：后端 `.env` 环境变量兜底
复制 `backend/.env.example` 为 `backend/.env` 并填入 Key：

```env
GEMINI_API_KEY=你的_Gemini_API_Key
DEEPSEEK_API_KEY=你的_DeepSeek_API_Key
```

---

## 运行后端测试

```powershell
backend\.venv\Scripts\python.exe -m pytest backend/tests -v
```

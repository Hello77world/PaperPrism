<div align="center">

<img src="assets/paperprism.png" width="88" alt="PaperPrism Logo" />

# PaperPrism

**プリズムのように、学術論文を構造化フローチャート・実証ソース検証・マルチモーダル対話・読書ノートへと分光する精読ワークベンチ**

[![简体中文](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-64748b?style=flat-square&labelColor=334155)](./README.md)
[![English](https://img.shields.io/badge/Language-English-64748b?style=flat-square&labelColor=334155)](./README.en.md)
[![日本語](https://img.shields.io/badge/%E8%A8%80%E8%AA%9E-%E6%97%A5%E6%9C%AC%E8%AA%9E-4f46e5?style=flat-square&labelColor=1e293b)](./README.ja.md)

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?style=flat-square&labelColor=334155)
![Frontend](https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-087EA4?style=flat-square&logo=react&logoColor=61DAFB&labelColor=334155)
![Backend](https://img.shields.io/badge/Backend-FastAPI%20%2B%20PyMuPDF-009688?style=flat-square&logo=fastapi&logoColor=white&labelColor=334155)
![Packaging](https://img.shields.io/badge/Packaging-Inno%20Setup%20%2B%20WebView2-6366f1?style=flat-square&labelColor=334155)
![Privacy](https://img.shields.io/badge/Privacy-Local--First%20%2B%20DPAPI-059669?style=flat-square&labelColor=334155)

[简体中文](./README.md) · [English](./README.en.md) · [日本語](./README.ja.md)

</div>

---

**PaperPrism** は、AI・コンピュータサイエンス・生命医科学・物理/化学/材料・工学・経済/社会科学などの研究者に向けた、**ローカルファースト（Local-First）のデスクトップ論文精読ワークベンチ**です。PDF をドラッグ＆ドロップするか、arXiv / DOI / PubMed / bioRxiv のリンクを貼り付けるだけで、**インタラクティブな手法フローチャート**、**原文座標と連動した主張・実験検証**、**論文全文対応のマルチモーダル AI 質問応答**、**PDF 蛍光ハイライト＆ノート機能**を統合提供し、Obsidian 向け Markdown・BibTeX・高解像度 SVG/PNG へワンクリックで出力できます。

---

## スクリーンショット

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/workspace-overview.jpg" alt="PaperPrism 3ペイン精読ワークベンチと用語ドロワー" width="100%" />
      <br />
      <sub><b>3 ペイン精読ワークベンチ</b>：ネイティブ PDF、要約、手法フローチャート、用語・数式記号ドロワーを統合</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/flowchart-expanded.jpg" alt="展開されたインタラクティブ手法フローチャート" width="100%" />
      <br />
      <sub><b>展開済み手法フローチャート</b>：サブモジュール、テンソル形状、数式番号、残差・損失フローを詳細表示</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/source-anchoring.jpg" alt="主張・アブレーション検証と PDF 原文ハイライト" width="100%" />
      <br />
      <sub><b>原文ソース連動の主張検証</b>：主張や実験根拠をクリックすると、左側 PDF の該当箇所を黄色下線でハイライト</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/multimodal-qa.jpg" alt="論文全文対応のマルチモーダル AI 質問応答" width="100%" />
      <br />
      <sub><b>論文全文マルチモーダル Q&amp;A</b>：数式・表に基づくおすすめ質問と、PDF 範囲キャプチャからの直接質問に対応</sub>
    </td>
  </tr>
</table>

---

## 主な機能

### 1. 構造化精読 & インタラクティブ手法フローチャート
- **マクロ / 詳細のワンクリック切替**：複雑なアーキテクチャを大枠のステージ単位に集約したり、全サブモジュールを一括展開可能。横方向（LR）/ 縦方向（TB）レイアウト切替、自動折り返し、表示密度調整に対応しています。
- **高解像度エクスポート**：ベクター形式 **SVG** および高精細 **2x PNG** として書き出し、ゼミ発表や研究ノートにそのまま活用できます。
- **分野別プリセット & サーベイモード**：専門分野ごとの抽出プリセットに加え、**サーベイモード（Survey Mode）**では分類体系図・総説インサイト・主要手法群の横断比較表を自動生成します。
- **AI 部分修正 & 元に戻す（Undo）**：図・要約・検証項目・用語集の一部だけを自然言語でピンポイント修正でき、1クリックで直前の状態へ戻せます。

### 2. 主張と根拠の原文トレーサビリティ（ハルシネーション対策）
- **原文の精密イエロー下線ジャンプ**：フローチャートのノード、新規性の主張、アブレーション根拠、チャット引用をクリックすると、左側の PDF が自動で該当箇所へスクロールし、見やすい黄色の下線で正確に強調表示します。
- **実証済み / 要検証の二段階チェック**：定量的なアブレーション・対照実験の裏付けがある主張と、裏付けが不足している主張を明確に区別します。
- **専門用語 & 数式記号ドロワー**：「重要用語」と「数式記号」をタブ分けして整理。項目をクリックしても PDF が勝手に飛ばず静かに解説だけを展開し、必要なときだけ「原文へジャンプ」ボタンで初出箇所へ移動できます。AI による用語の抜け漏れ補完にも対応。

### 3. 論文全文コンテキスト + マルチモーダル AI 追問
- **全文コンテキスト読込**：ページ順に整理された論文全文（最大 **20 万文字** をそのまま入力、超長文は全ページ均等カバー）を読み込むため、後半の実験表や付録に関する質問にも正確に回答します。
- **画像添付 + PDF 範囲切り抜き質問**：チャット入力欄での `Ctrl+V` スクリーンショット貼り付け、最大 4 枚の画像アップロードに加え、**PDF 上の図表・複雑な数式をドラッグで範囲選択し、そのまま AI へ送信して解説を求める**ことができます。
- **非ビジョンモデル自動警告**：使用中のモデルの視覚対応可否を自動判定。テキスト専用モデル（`deepseek-chat` や `deepseek-reasoner` など）で画像を添付しようとすると警告を表示し、ワンクリックで設定画面からマルチモーダルモデル（Gemini / DeepSeek V4.1 Flash / GPT-4o / Claude 等）へ切り替えられます。
- **学術向け Markdown & KaTeX 描画**：見出し階層・Markdown テーブル・引用ブロック・入れ子リスト・コピー可能なコードブロックに完全対応。学術用 KaTeX マクロ（`\bm`、`\indep`、`\argmax`、`\argmin`、`\mathbbm` 等）、クリック可能な `P.N` ページチップ、応答待ち経過タイマー、数式描画付きの追加質問提案を備えています。

### 4. 没入型 PDF リーダー & 注釈・ノート機能
- **快適な閲覧コントロール**：直接入力できるページジャンプとスクロール連動、ワンクリックでの PDF ペイン／要約バナー折りたたみ、さらに論文ごとの最終閲覧ページとレイアウト状態の自動保存に対応。
- **重なり防止の 4 色ソフトハイライト**：黄・緑・青・ピンクの 4 色ハイライトに対応。行間の重なりや単語末尾の欠けを自動補正し、本文の可読性を損ないません。
- **本文を隠さない余白ノートアイコン + その場編集ポップオーバー**：ノートアイコンをページ外側の余白に配置（文字に被りません）し、ワンクリックで表示/非表示を切替可能。クリックすると右ペインのタブを切り替えずにその場で軽量ポップオーバーから閲覧・編集できます。
- **注釈パネル & Markdown 書き出し**：全ハイライトとページメモを一覧・色別フィルタ・検索・編集可能。Obsidian 互換 Markdown エクスポート時には YAML Frontmatter・BibTeX 引用・すべての個人ノートを自動で含めます。

### 5. 論文ライブラリ & フォルダ管理
- **多様なインポート & 複数論文の並列解析**：ウィンドウ全体への複数 PDF ドラッグ＆ドロップ、または arXiv / DOI / PubMed / bioRxiv / 直接 PDF URL からの取り込みに対応。閲覧を止めずに複数論文をバックグラウンドで並列解析でき、スキャン PDF の視覚直読や長文論文の解析前コスト見積もりも搭載。
- **フォルダ整理 & 一括操作**：サイドバーで独自フォルダを作成し、**論文カードをフォルダへ直接ドラッグ＆ドロップ**して整理可能。複数選択による一括フォルダ移動・一括削除や、閲覧中の履歴ドロワーでのフォルダ絞り込みにも対応します。
- **API キー不要の 3 分野デモ論文**：AI アーキテクチャ、臨床ランダム化比較試験（RCT）、経済学の因果推論の 3 編を内蔵し、設定不要ですぐに全機能を体験できます。

### 6. ローカルファースト設計 & プライバシー保護
- **マルチプロバイダ BYOK + Windows DPAPI 暗号化**：Google Gemini、DeepSeek、各種 OpenAI 互換 API（GLM / Qwen / OpenRouter / SiliconFlow / Ollama 等）に対応。デスクトップ版では Windows ネイティブの `CryptProtectData` を用いて API キーを `secrets.dpapi` へ暗号化保存し、WebView キャッシュや DB に平文を残しません。
- **固定サイズ 4 タブ設定センター**：タブ切替時に高さがガタつかない統一モーダルに「モデルと API」「閲覧と解析」「フローチャート表示」「消費トークン統計」を集約。
- **厳格なデータ分離 & プライバシーゲート**：Fail-Closed 方式の `scripts/privacy_gate.py` を内蔵し、`.env`、`*.dpapi`、SQLite DB、ログ、個人パスがリポジトリや配布物へ混入するのを自動ブロックします。

---

## クイックスタート

### 方法 1：Windows 標準インストーラー（推奨・Python / Node 不要）

1. GitHub Releases から **`PaperPrism-v<version>-win64-setup.exe`** をダウンロードし、ウィザードに従ってインストールします（デフォルトはユーザー単位インストールのため管理者権限不要）。インストール後はデスクトップまたはスタートメニューからワンクリックで起動できます。
   - **Python Software Foundation 公式署名済みの Embeddable Python + WebView2** を採用しており、日常起動時は署名済み `pythonw.exe` を直接実行するため、未署名 PyInstaller バイナリ特有のウイルス対策ソフトによる起動遅延を大幅に低減します。
2. インストール不要のポータブル版を利用したい場合は、**`PaperPrism-v<version>-win64-standalone.zip`** を展開し、`.\create_shortcut.ps1` でデスクトップショートカットを作成できます：

```powershell
.\create_shortcut.ps1                  # 自動判定（署名済み runtime\pythonw.exe 優先、なければソース環境）
.\create_shortcut.ps1 -Mode Standalone # スタンドアロンランタイムを強制指定
.\create_shortcut.ps1 -Mode Source     # backend\.venv\Scripts\pythonw.exe を強制指定
```

> 起動時に Edge WebView2 Runtime を自動検出し（未導入時は Microsoft Edge App モードへ自動フォールバック）、多重起動の抑止と既存ウィンドウの前面表示、安定ポート `[8765, 8766, 8767]` の優先バインドを行います。

### 方法 2：開発者モード（フロント・バックエンド ホットリロード）

前提環境：**Python 3.10+** および **Node.js 18+**。プロジェクトルートで以下を実行します：

```powershell
.\start.ps1
```

- 仮想環境と依存関係を自動セットアップし、1 つのウィンドウで FastAPI（`http://127.0.0.1:8000`）と Vite（`http://localhost:5173`）を同時起動します。`Ctrl+C` で全プロセスを安全に終了できます。
- オプション：`.\start.ps1 -NoBrowser` / `.\start.ps1 -BackendOnly` / `.\start.ps1 -FrontendOnly`

---

## キーボードショートカット

| ショートカット | 対象画面 | 操作 |
|---|---|---|
| `Ctrl + B` | 精読ワークベンチ | 左側 PDF ペインの表示 / 非表示切替 |
| `Alt + 1` / `Alt + 2` / `Alt + 3` | 精読ワークベンチ | 「構造化精読」/「論文追問」/「注釈ノート」タブ切替 |
| `←` / `→` または `PageUp` / `PageDown` | 精読ワークベンチ（非入力時） | PDF の前ページ / 次ページへ移動 |
| `Ctrl + F` | PDF リーダー | PDF 内の全文キーワード検索 |
| `Ctrl + K` | ホームライブラリ | ライブラリ検索欄へフォーカス |
| `Ctrl + V` | 論文追問入力欄 | クリップボードの画像をそのまま添付 |
| `Enter` / `Shift + Enter` | 論文追問入力欄 | 質問を送信 / 改行 |
| `Esc` | モーダル / ポップオーバー / 全画面 | 現在のモーダル・浮動カードを閉じる / 全画面終了 |

---

## API キーの設定

### 方法 A：アプリ内の「設定センター」（推奨・BYOK + DPAPI 暗号化）
右上の **設定** → **モデルと API** から設定します。プロバイダごとに API キー・モデル・思考強度が独立して保存されます：
- **Google Gemini**：[Google AI Studio](https://aistudio.google.com/apikey) で API キーを取得（マルチモーダル画像読込対応）。
- **DeepSeek**：[DeepSeek Platform](https://platform.deepseek.com/api_keys) で API キーを作成（残高・消費額の照会に対応）。
- **カスタム OpenAI 互換 API**：Base URL と API キーを入力（GLM / Qwen / OpenRouter / SiliconFlow / Ollama 等）し、「一覧を更新」からモデルを選択。

### 方法 B：`.env` ファイルでのフォールバック設定
ユーザーデータディレクトリ（`%LOCALAPPDATA%\PaperPrism\.env`、開発時は `backend\.env` も対応）に `backend/.env.example` を参考に記述します：

```env
GEMINI_API_KEY=your_gemini_api_key
DEEPSEEK_API_KEY=your_deepseek_api_key
```

---

## 技術スタック & プロジェクト構成

| レイヤー | 主な採用技術 |
|---|---|
| フロントエンド | React 19 · TypeScript · Vite · Tailwind CSS · Lucide Icons |
| PDF / 数式 / グラフ | PDF.js v4 (`pdfjs-dist`) · KaTeX · React Flow (`@xyflow/react`) + Dagre |
| バックエンド | Python 3.10+ · FastAPI · Uvicorn · PyMuPDF (`fitz`) · SQLite (WAL) · OpenAI SDK / HTTPX |
| デスクトップ & ビルド | pywebview (Edge WebView2) · Win32 DPAPI / クリップボード連携 · PyInstaller (`paperprism.spec`) |

```text
PaperPrism/
├── desktop_app.py              # Windows デスクトップ起動エントリ（組込 Uvicorn + WebView2 + DPAPI）
├── paperprism.spec             # PyInstaller スタンドアロンビルド定義
├── start.ps1                   # 開発用ワンコマンド起動スクリプト（ホットリロード）
├── create_shortcut.ps1         # Windows デスクトップショートカット生成スクリプト
├── backend/
│   ├── main.py                 # FastAPI ルーター（取込・SSE 解析・マルチモーダル対話・注釈・フォルダ）
│   ├── runtime_paths.py        # ユーザーデータ分離パス & 旧 PaperLens からの自動移行
│   ├── schemas.py              # Pydantic スキーマ定義
│   ├── parsers/                # PyMuPDF テキスト・表・座標・図版抽出エンジン
│   ├── pipeline/               # 分野別プロンプト、2 段階 SSE 解析、全文チャット、部分修正パイプライン
│   ├── services/               # 統合 LLM クライアント、arXiv/DOI 取込、内蔵デモ、エラー診断
│   ├── storage/db.py           # SQLite 永続化（論文・チャット履歴・注釈・フォルダ）
│   └── tests/                  # pytest バックエンド／API テストスイート
├── frontend/
│   ├── src/
│   │   ├── App.tsx             # 3 ペイン可変レイアウト統合ワークベンチ
│   │   ├── components/         # PdfViewer, ArchGraph, PaperChatPanel, AnnotationPanel, SettingsModal, HomePage 等
│   │   ├── lib/                # API クライアント、設定＆移行、Markdown/SVG/PNG 出力、分野定義
│   │   └── utils/              # PDF TextLayer 選択範囲補正・座標マッチング
├── installer/
│   └── paperprism.iss          # Inno Setup 6 標準 Windows インストーラースクリプト（PSF 署名済みランタイム）
└── scripts/
    ├── build_installer.ps1     # 推奨：署名済み Embeddable ランタイム + Setup.exe ビルド + プライバシー／スモーク検証
    ├── build_release.ps1       # 旧方式：PyInstaller パッケージングスクリプト
    ├── build_portable_source.ps1 # クリーンなポータブルソース配布パッケージ生成
    ├── install_and_run.ps1     # ソース配布版のワンクリック環境構築＆起動
    └── privacy_gate.py         # Fail-Closed プライバシー・データ漏洩防止ゲート
```

---

## データ保存先と旧バージョンからの自動移行

実行時データ（`papers.db`、`secrets.dpapi`、`pdfs/`、`figures/`、`webview_storage/`、`logs/`）はすべてインストールディレクトリ外に安全に分離保存されます：

1. **環境変数指定**：`PAPERPRISM_DATA_DIR`（旧 `PAPERLENS_DATA_DIR` / `PAPER_APP_DATA_DIR` とも後方互換）
2. **ポータブルモード**：`PAPERPRISM_PORTABLE=1` を設定するか、`PaperPrism.exe` と同じフォルダに空の `portable.flag` を配置すると `<アプリフォルダ>\.paperprism_user_data` に保存
3. **標準パス**：Windows では `%LOCALAPPDATA%\PaperPrism`（その他 OS では `~/.local/share/PaperPrism`）

> **旧 PaperLens からのシームレス移行**：初回起動時に新フォルダへ `papers.db` が存在せず、旧 `%LOCALAPPDATA%\PaperLens` が検出された場合、既存の論文ライブラリ・PDF・注釈・チャット履歴・設定を **非破壊で自動コピー** し、フロントエンドの `paperlens_*` 設定も自動で移行します（旧 `PaperLens` フォルダは削除されません）。

---

## ビルド・テスト・プライバシーチェック

### フロントエンドビルド & バックエンドテスト

```powershell
# フロントエンド型チェック & 本番ビルド
cd frontend
npx tsc --noEmit
npm run build
cd ..

# バックエンド全テスト実行
backend\.venv\Scripts\python.exe -m pytest backend/tests -v
```

### Windows インストーラーのビルドと検証

前提ツール：**Inno Setup 6**（`winget install JRSoftware.InnoSetup` で導入可能）。

```powershell
# 方法 A（推奨）：署名済み Embeddable ランタイム + Setup.exe + ポータブル ZIP + プライバシー＆スモーク検証
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Version 1.4.0

# frontend/dist が最新の場合はフロントビルドを省略可能
powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Version 1.4.0 -SkipFrontendBuild

# 方法 B：軽量ポータブルソース版の生成
powershell -ExecutionPolicy Bypass -File scripts\build_portable_source.ps1
```

コミット前にはリポジトリ全体のプライバシー検査の実行を推奨します：

```powershell
backend\.venv\Scripts\python.exe scripts\privacy_gate.py --mode git
```

---

## ロードマップ・コントリビュート・ライセンス

- **ロードマップ**：
  - [ ] 複数論文の横断比較 Q&A とサーベイ比較マトリクス自動生成
  - [ ] Zotero / BibTeX ライブラリとの双方向同期
  - [ ] macOS / Linux ネイティブデスクトップパッケージ対応
- **コントリビュート**：Issue や Pull Request を歓迎します。PR 作成前に `npx tsc --noEmit`、`pytest backend/tests`、`privacy_gate.py --mode git` がすべて通ることをご確認ください。GitHub リポジトリ名が `PaperPrism` へ変更されている場合は新しいリモート URL をご利用ください。
- **ライセンス**：リポジトリルートの `LICENSE` ファイルをご参照ください。

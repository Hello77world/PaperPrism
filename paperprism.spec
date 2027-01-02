# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for PaperPrism V1.3 Windows standalone desktop bundle.

Security invariants:
  - Bundles ONLY read-only production frontend (`frontend/dist`) and static `assets/`.
  - NEVER bundles `.env`, `*.dpapi`, `secrets.dpapi`, `backend/data`, `logs`,
    `webview_storage`, `edge_app_profile`, `backend/tests`, or `_github_refs`.
"""
from __future__ import annotations

import json
from pathlib import Path
from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
)

PROJECT_ROOT = Path(SPECPATH).resolve()
MANIFEST_PATH = PROJECT_ROOT / "packaging_manifest.json"
if not MANIFEST_PATH.is_file():
    raise SystemExit(f"Missing shared packaging manifest: {MANIFEST_PATH}")
MANIFEST = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))

FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"
ASSETS_DIR = PROJECT_ROOT / "assets"
ICON_FILE = ASSETS_DIR / "paperprism.ico"

if not (FRONTEND_DIST / "index.html").is_file():
    raise SystemExit(
        f"Missing production frontend build: {FRONTEND_DIST / 'index.html'}. "
        "Run `npm run build` in frontend/ before packaging."
    )

if not ICON_FILE.is_file():
    raise SystemExit(f"Missing application icon: {ICON_FILE}")

# Read-only static assets only (driven by shared packaging_manifest.json)
datas = [
    (str(MANIFEST_PATH), "."),
    (str(FRONTEND_DIST), "frontend/dist"),
    (str(ASSETS_DIR), "assets"),
]
for static_dir in MANIFEST.get("static_data_dirs", []):
    src_dir = PROJECT_ROOT / static_dir["src"]
    glob_pat = static_dir.get("glob", "*")
    min_files = int(static_dir.get("required_min_files", 1))
    matched = list(src_dir.glob(glob_pat)) if src_dir.is_dir() else []
    if len(matched) < min_files:
        raise SystemExit(
            f"Missing required static data files in {src_dir} "
            f"(pattern={glob_pat!r}, found={len(matched)}, required>={min_files})"
        )
    datas.append((str(src_dir), static_dir["dest"]))
datas += collect_data_files("webview")
datas += collect_data_files("certifi")
datas += collect_data_files("clr_loader")
datas += collect_data_files("pythonnet")

binaries = []
binaries += collect_dynamic_libs("pymupdf")
binaries += collect_dynamic_libs("webview")
binaries += collect_dynamic_libs("clr_loader")
binaries += collect_dynamic_libs("pythonnet")

hiddenimports = [
    # PaperPrism backend core & V1.3 modules
    "backend.runtime_paths",
    "backend.config",
    "backend.schemas",
    "backend.main",
    "backend.routers",
    "backend.routers.analysis",
    "backend.routers.annotations",
    "backend.routers.chats",
    "backend.routers.deps",
    "backend.routers.folders",
    "backend.routers.papers",
    "backend.routers.system",
    "backend.pipeline.domain_profiles",
    "backend.pipeline.extractor",
    "backend.pipeline.prompts",
    "backend.services.paper_importer",
    "backend.services.demo_paper",
    "backend.services.arxiv_service",
    "backend.services.llm_client",
    "backend.services.diagnostics",
    "backend.services.update_checker",
    "backend.parsers.base",
    "backend.parsers.pymupdf_parser",
    "backend.storage.db",
    # Uvicorn / FastAPI / Starlette / AnyIO / Multipart dynamic imports
    "fastapi",
    "starlette",
    "starlette.responses",
    "starlette.staticfiles",
    "starlette.middleware",
    "starlette.middleware.cors",
    "uvicorn",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "anyio._backends._asyncio",
    "sniffio",
    "multipart",
    "python_multipart",
    # PDF parsing
    "fitz",
    "pymupdf",
    # Desktop WebView2 & .NET bridge
    "webview",
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
    "clr",
    "clr_loader",
    "clr_loader.ffi",
    "pythonnet",
    "bottle",
    "proxy_tools",
    # LLM & HTTP & Validation clients
    "openai",
    "httpx",
    "httpcore",
    "h11",
    "pydantic",
    "pydantic_core",
    "dotenv",
    "sqlite3",
    "certifi",
]
hiddenimports += collect_submodules(
    "backend",
    filter=lambda name: not name.startswith("backend.tests"),
)
hiddenimports += collect_submodules("clr_loader")
hiddenimports += collect_submodules(
    "uvicorn",
    filter=lambda name: not name.startswith(
        ("uvicorn.supervisors", "uvicorn.protocols.websockets")
    ),
)
hiddenimports = sorted(set(hiddenimports))

excludes = [
    "pytest",
    "_pytest",
    "backend.tests",
    "tkinter",
    "matplotlib",
    "scipy",
    "pandas",
    "numpy",
    "IPython",
    "jupyter",
    # Unused server/stdlib modules excluded to shrink bundle & avoid slow native imports at launch
    "watchfiles",
    "websockets",
    "wsproto",
    "yaml",
    "pydoc",
    "doctest",
    "lib2to3",
    "unittest",
]


def _is_forbidden_bundle_entry(dest_name: str, src_name: str = "") -> bool:
    """Fail-safe filter ensuring runtime data, logs, tests, .env, and *.dpapi are never bundled."""
    for raw in (dest_name, src_name):
        norm = str(raw or "").replace("\\", "/").lower()
        parts = [p for p in norm.split("/") if p]
        if not parts:
            continue
        fname = parts[-1]
        if fname in {".env", "secrets.dpapi", "portable.flag"} or fname.endswith(".dpapi"):
            return True
        if fname.endswith(".env") and fname != ".env.example":
            return True
        if fname.startswith(".env.") and fname != ".env.example":
            return True
        if any(
            seg
            in {
                "logs",
                "webview_storage",
                "edge_app_profile",
                "_github_refs",
                ".paperprism_user_data",
                ".paperlens_user_data",
            }
            for seg in parts
        ):
            return True
        for idx in range(len(parts) - 1):
            pair = (parts[idx], parts[idx + 1])
            if pair in {("backend", "data"), ("backend", "tests")}:
                return True
    return False


block_cipher = None

a = Analysis(
    [str(PROJECT_ROOT / "desktop_app.py")],
    pathex=[str(PROJECT_ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

a.datas = [item for item in a.datas if not _is_forbidden_bundle_entry(item[0], item[1])]
a.binaries = [item for item in a.binaries if not _is_forbidden_bundle_entry(item[0], item[1])]

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="PaperPrism",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ICON_FILE),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="PaperPrism",
)

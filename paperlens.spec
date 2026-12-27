# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for PaperLens V1.2 Windows standalone desktop bundle.

Security invariants:
  - Bundles ONLY read-only production frontend (`frontend/dist`) and static `assets/`.
  - NEVER bundles `.env`, `backend/data`, `logs`, `webview_storage`, `edge_app_profile`,
    `backend/tests`, or `_github_refs`.
"""
from __future__ import annotations

from pathlib import Path
from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
)

PROJECT_ROOT = Path(SPECPATH).resolve()
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"
ASSETS_DIR = PROJECT_ROOT / "assets"
ICON_FILE = ASSETS_DIR / "paperlens.ico"

if not (FRONTEND_DIST / "index.html").is_file():
    raise SystemExit(
        f"Missing production frontend build: {FRONTEND_DIST / 'index.html'}. "
        "Run `npm run build` in frontend/ before packaging."
    )

if not ICON_FILE.is_file():
    raise SystemExit(f"Missing application icon: {ICON_FILE}")

# Read-only static assets only (explicit whitelist)
datas = [
    (str(FRONTEND_DIST), "frontend/dist"),
    (str(ASSETS_DIR), "assets"),
]
datas += collect_data_files("webview")
datas += collect_data_files("certifi")

binaries = []
binaries += collect_dynamic_libs("pymupdf")
binaries += collect_dynamic_libs("webview")

hiddenimports = [
    # Uvicorn / FastAPI / Starlette / AnyIO dynamic imports
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "anyio._backends._asyncio",
    "multipart",
    "python_multipart",
    # PDF parsing
    "fitz",
    "pymupdf",
    # Desktop WebView2 shell
    "webview",
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
    "clr",
    "pythonnet",
    "bottle",
    "proxy_tools",
    # LLM & HTTP clients
    "openai",
    "httpx",
    "httpcore",
    "h11",
    "pydantic",
    "dotenv",
    "sqlite3",
    "certifi",
]
hiddenimports += collect_submodules(
    "backend",
    filter=lambda name: not name.startswith("backend.tests"),
)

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
]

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

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="PaperLens",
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
    name="PaperLens",
)

from __future__ import annotations

import ctypes
import logging
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

LOGS_DIR = PROJECT_ROOT / "logs"
DESKTOP_LOG_PATH = LOGS_DIR / "desktop.log"
ICON_PATH = PROJECT_ROOT / "assets" / "paperlens.ico"
FRONTEND_INDEX_PATH = PROJECT_ROOT / "frontend" / "dist" / "index.html"
WEBVIEW_STORAGE_DIR = PROJECT_ROOT / "backend" / "data" / "webview_storage"
EDGE_PROFILE_DIR = PROJECT_ROOT / "backend" / "data" / "edge_app_profile"

APP_TITLE = "PaperLens — 深度学习论文精读工作台"
APP_USER_MODEL_ID = "PaperLens.Desktop.V1"
PREFERRED_HOST = "127.0.0.1"
PREFERRED_PORT = 8765


class _NullSafeWriter:
    """Fallback stream wrapper for pythonw.exe where sys.stdout/sys.stderr may be None."""

    def __init__(self, log_path: Path) -> None:
        self._log_path = log_path

    def write(self, data: str) -> int:
        if not data:
            return 0
        try:
            self._log_path.parent.mkdir(parents=True, exist_ok=True)
            with self._log_path.open("a", encoding="utf-8", errors="replace") as fh:
                fh.write(data)
        except Exception:
            pass
        return len(data)

    def flush(self) -> None:
        return None

    def isatty(self) -> bool:
        return False


def configure_desktop_logging(log_path: Path = DESKTOP_LOG_PATH) -> logging.Logger:
    """Safely configure file logging and guard sys.stdout/sys.stderr when launched via pythonw.exe."""
    log_path.parent.mkdir(parents=True, exist_ok=True)
    if sys.stdout is None:
        sys.stdout = _NullSafeWriter(log_path)  # type: ignore[assignment]
    if sys.stderr is None:
        sys.stderr = _NullSafeWriter(log_path)  # type: ignore[assignment]

    logger = logging.getLogger("paperlens.desktop")
    logger.setLevel(logging.INFO)
    if not logger.handlers:
        handler = logging.FileHandler(str(log_path), encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s"))
        logger.addHandler(handler)
    return logger


def _show_error_box(title: str, message: str) -> None:
    if sys.platform == "win32":
        try:
            ctypes.windll.user32.MessageBoxW(0, message, title, 0x00000010)
            return
        except Exception:
            pass
    try:
        sys.stderr.write(f"[{title}] {message}\n")
    except Exception:
        pass


def _set_windows_app_id() -> None:
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)
    except Exception:
        pass


def _try_focus_existing_window() -> bool:
    """If a PaperLens desktop window is already open, restore and focus it."""
    if sys.platform != "win32":
        return False
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, APP_TITLE)
        if hwnd:
            SW_RESTORE = 9
            user32.ShowWindow(hwnd, SW_RESTORE)
            user32.SetForegroundWindow(hwnd)
            return True
    except Exception:
        pass
    return False


def _apply_win32_window_icon(icon_path: Path = ICON_PATH) -> None:
    """Ensure the Windows window and taskbar icon use our multi-res paperlens.ico."""
    if sys.platform != "win32" or not icon_path.is_file():
        return
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, APP_TITLE)
        if not hwnd:
            return
        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x00000010
        WM_SETICON = 0x0080
        ICON_SMALL = 0
        ICON_BIG = 1
        hicon_big = user32.LoadImageW(None, str(icon_path), IMAGE_ICON, 48, 48, LR_LOADFROMFILE)
        hicon_small = user32.LoadImageW(None, str(icon_path), IMAGE_ICON, 16, 16, LR_LOADFROMFILE)
        if hicon_big:
            user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_big)
        if hicon_small:
            user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_small)
    except Exception:
        pass


_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _is_paperlens_healthy(host: str, port: int, timeout: float = 1.0) -> bool:
    url = f"http://{host}:{port}/api/health"
    try:
        with _NO_PROXY_OPENER.open(url, timeout=timeout) as resp:
            if resp.status == 200:
                body = resp.read().decode("utf-8", errors="ignore")
                return '"status":"ok"' in body.replace(" ", "")
    except Exception:
        return False
    return False


def _is_port_free(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
            return True
        except OSError:
            return False


def _pick_free_port(host: str) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def _find_msedge_executable() -> str | None:
    candidates = [
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
        / "Microsoft"
        / "Edge"
        / "Application"
        / "msedge.exe",
        Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        / "Microsoft"
        / "Edge"
        / "Application"
        / "msedge.exe",
        Path(os.environ.get("LOCALAPPDATA", ""))
        / "Microsoft"
        / "Edge"
        / "Application"
        / "msedge.exe",
    ]
    for path in candidates:
        if path.is_file():
            return str(path)
    return shutil.which("msedge") or shutil.which("msedge.exe")


class EmbeddedBackendServer:
    """Runs FastAPI + Uvicorn inside a daemon thread without console stdout dependency."""

    def __init__(self, host: str, port: int, logger: logging.Logger) -> None:
        self.host = host
        self.port = port
        self.logger = logger
        self._server: Any = None
        self._thread: threading.Thread | None = None
        self._startup_error: BaseException | None = None

    def start(self, ready_timeout: float = 15.0) -> None:
        import uvicorn
        from backend.main import app

        class _ThreadUvicornServer(uvicorn.Server):
            def install_signal_handlers(self) -> None:
                return None

        config = uvicorn.Config(
            app=app,
            host=self.host,
            port=self.port,
            log_config=None,
            access_log=False,
        )
        self._server = _ThreadUvicornServer(config)

        def _run() -> None:
            try:
                self._server.run()
            except BaseException as exc:
                self._startup_error = exc
                self.logger.exception("Uvicorn backend thread terminated with error")

        self._thread = threading.Thread(target=_run, name="paperlens-uvicorn", daemon=True)
        self._thread.start()

        deadline = time.monotonic() + ready_timeout
        while time.monotonic() < deadline:
            if self._startup_error is not None:
                raise RuntimeError(f"内置后端服务启动异常：{self._startup_error}") from self._startup_error
            if _is_paperlens_healthy(self.host, self.port, timeout=0.6):
                self.logger.info("Embedded FastAPI server ready at http://%s:%d", self.host, self.port)
                return
            time.sleep(0.12)

        raise TimeoutError(f"内置后端服务在 {ready_timeout:.0f} 秒内未就绪（http://{self.host}:{self.port}）。")

    def stop(self) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=3.5)
        self.logger.info("Embedded FastAPI server stopped.")


def _launch_pywebview_window(url: str, logger: logging.Logger) -> None:
    import webview

    WEBVIEW_STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True

    window = webview.create_window(
        title=APP_TITLE,
        url=url,
        width=1440,
        height=900,
        min_size=(1024, 680),
        resizable=True,
        confirm_close=False,
    )

    def _on_shown() -> None:
        _apply_win32_window_icon(ICON_PATH)

    try:
        window.events.shown += _on_shown
    except Exception:
        pass

    logger.info("Starting pywebview (edgechromium) window -> %s", url)
    webview.start(
        gui="edgechromium",
        private_mode=False,
        storage_path=str(WEBVIEW_STORAGE_DIR),
        icon=str(ICON_PATH) if ICON_PATH.is_file() else None,
    )


def _launch_edge_app_window(url: str, logger: logging.Logger) -> None:
    edge = _find_msedge_executable()
    if not edge:
        raise RuntimeError("未找到可用的 WebView2 或 Microsoft Edge 运行环境，无法打开桌面窗口。")

    EDGE_PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    cmd = [
        edge,
        f"--app={url}",
        f"--user-data-dir={EDGE_PROFILE_DIR}",
        "--window-size=1440,900",
        "--new-window",
        "--no-first-run",
        "--no-default-browser-check",
    ]
    logger.info("Starting fallback Edge App window -> %s", url)
    proc = subprocess.Popen(cmd, cwd=str(PROJECT_ROOT))
    proc.wait()


def main() -> int:
    logger = configure_desktop_logging()
    _set_windows_app_id()
    logger.info("Launching PaperLens Desktop App...")

    if not FRONTEND_INDEX_PATH.is_file():
        msg = (
            "未检测到前端生产构建文件（frontend/dist/index.html）。\n\n"
            "请先在项目 frontend 目录下运行 npm run build，然后再双击桌面 PaperLens 图标启动。"
        )
        logger.error(msg)
        _show_error_box("PaperLens 缺少前端构建产物", msg)
        return 1

    owned_server: EmbeddedBackendServer | None = None
    try:
        # Single-instance check on preferred port 8765
        if _is_paperlens_healthy(PREFERRED_HOST, PREFERRED_PORT, timeout=0.8):
            logger.info("Detected existing PaperLens backend on %s:%d", PREFERRED_HOST, PREFERRED_PORT)
            if _try_focus_existing_window():
                logger.info("Focused existing PaperLens window; exiting duplicate launcher.")
                return 0
            port = PREFERRED_PORT
        else:
            if _is_port_free(PREFERRED_HOST, PREFERRED_PORT):
                port = PREFERRED_PORT
            else:
                port = _pick_free_port(PREFERRED_HOST)
                logger.warning("Preferred port %d occupied by another process; using free port %d", PREFERRED_PORT, port)

            owned_server = EmbeddedBackendServer(PREFERRED_HOST, port, logger)
            owned_server.start()

        app_url = f"http://{PREFERRED_HOST}:{port}/"
        try:
            _launch_pywebview_window(app_url, logger)
        except Exception as webview_err:
            logger.warning("pywebview unavailable or failed (%s); falling back to Edge App window.", webview_err)
            _launch_edge_app_window(app_url, logger)
        return 0
    except Exception as exc:
        logger.error("Fatal error in PaperLens Desktop App:\n%s", traceback.format_exc())
        _show_error_box(
            "PaperLens 启动失败",
            f"PaperLens 桌面端未能正常启动：\n\n{exc}\n\n详细日志已保存至：\n{DESKTOP_LOG_PATH}",
        )
        return 1
    finally:
        if owned_server is not None:
            owned_server.stop()


if __name__ == "__main__":
    raise SystemExit(main())

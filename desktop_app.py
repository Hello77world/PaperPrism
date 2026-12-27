from __future__ import annotations

import argparse
import base64
import ctypes
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import shutil
import signal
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


_INITIAL_APP_ROOT = (
    Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent)).resolve()
    if getattr(sys, "frozen", False)
    else Path(__file__).resolve().parent
)
if str(_INITIAL_APP_ROOT) not in sys.path:
    sys.path.insert(0, str(_INITIAL_APP_ROOT))

from backend.runtime_paths import (  # noqa: E402
    ensure_user_data_dirs,
    get_app_root,
    get_assets_dir,
    get_edge_profile_dir,
    get_frontend_dist_dir,
    get_logs_dir,
    get_user_data_dir,
    get_webview_storage_dir,
    is_portable_mode,
)

PROJECT_ROOT = get_app_root()
LOGS_DIR = get_logs_dir()
DESKTOP_LOG_PATH = LOGS_DIR / "desktop.log"
ICON_PATH = get_assets_dir() / "paperlens.ico"
FRONTEND_INDEX_PATH = get_frontend_dist_dir() / "index.html"
WEBVIEW_STORAGE_DIR = get_webview_storage_dir()
EDGE_PROFILE_DIR = get_edge_profile_dir()

APP_TITLE = "PaperLens — 多学科论文精读工作台"
APP_TITLE_PREFIX = "PaperLens"
APP_USER_MODEL_ID = "PaperLens.Desktop.V1.2"
APP_VERSION = "1.2.0"
PREFERRED_HOST = "127.0.0.1"
PREFERRED_PORT = 8765
PORT_CANDIDATES: tuple[int, ...] = (8765, 8766, 8767)
SINGLE_INSTANCE_MUTEX_NAME = r"Local\PaperLensDesktopSingleInstance"

_WEBVIEW2_CLIENT_GUID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

# Secret redaction patterns applied to both logger records and null-safe stdout/stderr writes
_REDACT_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # OpenAI / DeepSeek / Anthropic / OpenRouter keys (sk-...)
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}"), "sk-***REDACTED***"),
    # Google Gemini API keys (AIza...)
    (re.compile(r"\bAIza[0-9A-Za-z_\-]{12,}"), "AIza***REDACTED***"),
    # GitHub personal access tokens
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}"), "ghp_***REDACTED***"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{12,}"), "github_pat_***REDACTED***"),
    # Zhipu GLM API keys (<32-hex>.<secret>)
    (re.compile(r"\b[0-9a-fA-F]{24,64}\.[A-Za-z0-9_\-]{10,40}\b"), "***ZHIPU_KEY_REDACTED***"),
    # Authorization: Bearer <token>
    (re.compile(r"(?i)(Bearer\s+)[^\s\"',;\}]+"), r"\1***REDACTED***"),
    # Custom BYOK header X-LLM-Api-Key
    (re.compile(r"(?i)(X-LLM-Api-Key[\"'\s:=]+)[^\s\"',;\}]+"), r"\1***REDACTED***"),
    # Query string ?key=... or &api_key=...
    (re.compile(r"(?i)([?&](?:api_)?key=)[^&\s\"']+"), r"\1***REDACTED***"),
    # Generic Windows user home directory path (drive letter + Users + username)
    (re.compile(r"(?i)[A-Z]:[\\/]+Users[\\/]+[^\\/\s\"']+"), "~"),
)


def redact_sensitive_text(text: str) -> str:
    """Mask API keys, auth headers, query keys, and local user profile paths."""
    if not text:
        return text
    cleaned = text
    try:
        home_str = str(Path.home())
        if home_str and len(home_str) >= 4:
            cleaned = re.sub(re.escape(home_str), "~", cleaned, flags=re.IGNORECASE)
            home_posix = home_str.replace("\\", "/")
            if home_posix != home_str:
                cleaned = re.sub(re.escape(home_posix), "~", cleaned, flags=re.IGNORECASE)
    except Exception:
        pass
    for pattern, repl in _REDACT_PATTERNS:
        cleaned = pattern.sub(repl, cleaned)
    return cleaned


class SecretRedactingFilter(logging.Filter):
    """Logging filter that redacts secrets and local user paths before emission."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
            record.msg = redact_sensitive_text(rendered)
            record.args = None
        except Exception:
            record.msg = redact_sensitive_text(str(record.msg))
            record.args = None

        if record.exc_info:
            try:
                exc_text = "".join(traceback.format_exception(*record.exc_info))
                record.exc_text = redact_sensitive_text(exc_text).rstrip()
                record.exc_info = None
            except Exception:
                pass
        elif record.exc_text:
            record.exc_text = redact_sensitive_text(record.exc_text)
        return True


class _NullSafeWriter:
    """Fallback stream wrapper for pythonw.exe / frozen windowed mode where stdout/stderr is None."""

    def __init__(self, log_path: Path) -> None:
        self._log_path = log_path

    def write(self, data: str) -> int:
        if not data:
            return 0
        safe_data = redact_sensitive_text(str(data))
        try:
            self._log_path.parent.mkdir(parents=True, exist_ok=True)
            with self._log_path.open("a", encoding="utf-8", errors="replace") as fh:
                fh.write(safe_data)
        except Exception:
            pass
        return len(data)

    def flush(self) -> None:
        return None

    def isatty(self) -> bool:
        return False


def configure_desktop_logging(log_path: Path | None = None) -> logging.Logger:
    """Configure rotating file logging (5MB x 3) with secret redaction and pythonw stream guard."""
    target_path = Path(log_path) if log_path is not None else (get_logs_dir() / "desktop.log")
    target_path.parent.mkdir(parents=True, exist_ok=True)

    if sys.stdout is None:
        sys.stdout = _NullSafeWriter(target_path)  # type: ignore[assignment]
    if sys.stderr is None:
        sys.stderr = _NullSafeWriter(target_path)  # type: ignore[assignment]

    logger = logging.getLogger("paperlens.desktop")
    logger.setLevel(logging.INFO)
    logger.propagate = False

    redactor = SecretRedactingFilter()
    target_resolved = str(target_path.resolve())

    # Replace existing file handler if pointing to a different file (e.g., during tests)
    existing_match = False
    for handler in list(logger.handlers):
        base_file = getattr(handler, "baseFilename", None)
        if base_file and str(Path(base_file).resolve()) == target_resolved:
            existing_match = True
            if not any(isinstance(f, SecretRedactingFilter) for f in handler.filters):
                handler.addFilter(redactor)
        else:
            logger.removeHandler(handler)
            try:
                handler.close()
            except Exception:
                pass

    if not existing_match:
        handler = RotatingFileHandler(
            str(target_path),
            maxBytes=5 * 1024 * 1024,
            backupCount=3,
            encoding="utf-8",
        )
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s"))
        handler.addFilter(redactor)
        logger.addHandler(handler)

    if not any(isinstance(f, SecretRedactingFilter) for f in logger.filters):
        logger.addFilter(redactor)

    return logger


def _show_message_box(title: str, message: str, flags: int) -> None:
    if sys.platform == "win32":
        try:
            ctypes.windll.user32.MessageBoxW(0, message, title, flags)
            return
        except Exception:
            pass
    try:
        sys.stderr.write(f"[{title}] {message}\n")
    except Exception:
        pass


def _show_error_box(title: str, message: str) -> None:
    _show_message_box(title, message, 0x00000010)


def _show_info_box(title: str, message: str) -> None:
    _show_message_box(title, message, 0x00000040)


def _set_windows_app_id() -> None:
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)
    except Exception:
        pass


def _acquire_single_instance_mutex(name: str = SINGLE_INSTANCE_MUTEX_NAME) -> tuple[int | None, bool]:
    """Acquire a Windows Named Mutex. Returns ``(handle, already_exists)``."""
    if sys.platform != "win32":
        return None, False
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p]
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        handle = kernel32.CreateMutexW(None, False, name)
        last_err = ctypes.get_last_error()
        ERROR_ALREADY_EXISTS = 183
        if not handle:
            return None, False
        return int(handle), last_err == ERROR_ALREADY_EXISTS
    except Exception:
        return None, False


def _release_single_instance_mutex(handle: int | None) -> None:
    if sys.platform != "win32" or not handle:
        return
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel32.CloseHandle.restype = ctypes.c_bool
        kernel32.CloseHandle(ctypes.c_void_p(handle))
    except Exception:
        pass


def _find_paperlens_window_hwnd(title_prefix: str = APP_TITLE_PREFIX) -> int:
    """Locate a visible PaperLens top-level window by exact title or prefix match via EnumWindows."""
    if sys.platform != "win32":
        return 0
    try:
        user32 = ctypes.windll.user32
        exact = user32.FindWindowW(None, APP_TITLE)
        if exact and user32.IsWindowVisible(exact):
            return int(exact)

        matches: list[int] = []
        prefix_lower = title_prefix.lower()

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def _enum_proc(hwnd: int, _lparam: int) -> bool:
            if not user32.IsWindowVisible(hwnd):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value.strip()
            title_lower = title.lower()
            if title_lower.startswith(prefix_lower) or f"{prefix_lower} —" in title_lower or f"{prefix_lower} -" in title_lower:
                matches.append(int(hwnd))
                return False
            return True

        user32.EnumWindows(_enum_proc, 0)
        return matches[0] if matches else 0
    except Exception:
        return 0


def _try_focus_existing_window() -> bool:
    """If a PaperLens desktop window is already open, restore and bring it to foreground."""
    if sys.platform != "win32":
        return False
    try:
        user32 = ctypes.windll.user32
        hwnd = _find_paperlens_window_hwnd(APP_TITLE_PREFIX)
        if hwnd:
            SW_RESTORE = 9
            SW_SHOW = 5
            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, SW_RESTORE)
            else:
                user32.ShowWindow(hwnd, SW_SHOW)
            user32.SetForegroundWindow(hwnd)
            return True
    except Exception:
        pass
    return False


def _apply_win32_window_icon(icon_path: Path | None = None) -> None:
    """Ensure the Windows window and taskbar icon use our multi-res paperlens.ico."""
    resolved_icon = icon_path if icon_path is not None else (get_assets_dir() / "paperlens.ico")
    if sys.platform != "win32" or not resolved_icon.is_file():
        return
    try:
        user32 = ctypes.windll.user32
        hwnd = _find_paperlens_window_hwnd(APP_TITLE_PREFIX)
        if not hwnd:
            return
        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x00000010
        WM_SETICON = 0x0080
        ICON_SMALL = 0
        ICON_BIG = 1
        hicon_big = user32.LoadImageW(None, str(resolved_icon), IMAGE_ICON, 48, 48, LR_LOADFROMFILE)
        hicon_small = user32.LoadImageW(None, str(resolved_icon), IMAGE_ICON, 16, 16, LR_LOADFROMFILE)
        if hicon_big:
            user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_big)
        if hicon_small:
            user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_small)
    except Exception:
        pass


def _is_webview2_runtime_installed() -> bool:
    """Check Windows registry for Edge WebView2 Runtime to prevent silent IE11 downgrade."""
    if sys.platform != "win32":
        return True
    try:
        import winreg
    except ImportError:
        return False

    reg_paths = (
        (winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}"),
        (winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}"),
        (winreg.HKEY_CURRENT_USER, rf"Software\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_CLIENT_GUID}"),
    )
    for hive, subkey in reg_paths:
        try:
            with winreg.OpenKey(hive, subkey) as key:
                pv, _reg_type = winreg.QueryValueEx(key, "pv")
                if isinstance(pv, str) and pv.strip() and pv.strip() != "0.0.0.0":
                    return True
        except OSError:
            continue
    return False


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


def _find_running_paperlens_port(host: str) -> int | None:
    for candidate in PORT_CANDIDATES:
        if _is_paperlens_healthy(host, candidate, timeout=0.6):
            return candidate
    return None


def _select_stable_port(host: str, logger: logging.Logger) -> int:
    """Prefer fixed ports [8765, 8766, 8767] to keep localStorage origin stable across launches."""
    for candidate in PORT_CANDIDATES:
        if _is_port_free(host, candidate):
            if candidate != PREFERRED_PORT:
                logger.warning("Preferred port %d occupied; selected stable fallback port %d", PREFERRED_PORT, candidate)
            return candidate
    fallback_port = _pick_free_port(host)
    logger.warning(
        "All preferred ports %s occupied by other processes; using ephemeral port %d",
        list(PORT_CANDIDATES),
        fallback_port,
    )
    return fallback_port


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


def _sanitize_filename(filename: str, default_name: str) -> str:
    raw = (filename or "").strip()
    name = Path(raw).name if raw else default_name
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(". ")
    return cleaned or default_name


def _file_types_for_extension(ext: str) -> tuple[str, ...]:
    normalized = ext.lower().lstrip(".")
    if normalized == "md":
        return ("Markdown (*.md)", "Text (*.txt)", "All files (*.*)")
    if normalized == "png":
        return ("PNG Image (*.png)", "All files (*.*)")
    if normalized == "svg":
        return ("SVG Vector Image (*.svg)", "All files (*.*)")
    if normalized == "json":
        return ("JSON (*.json)", "All files (*.*)")
    if normalized == "txt":
        return ("Text (*.txt)", "All files (*.*)")
    if normalized == "pdf":
        return ("PDF Document (*.pdf)", "All files (*.*)")
    return ("All files (*.*)",)


class DesktopJsApi:
    """Bridge exposed to frontend via ``window.pywebview.api`` for native file export & runtime info."""

    def __init__(self, logger: logging.Logger) -> None:
        self._logger = logger
        self._window: Any = None

    def _bind_window(self, window: Any) -> None:
        self._window = window

    def _prompt_save_path(self, filename: str, file_types: tuple[str, ...]) -> str | None:
        if self._window is None:
            raise RuntimeError("桌面窗口尚未就绪，无法打开保存对话框。")
        import webview

        dialog_enum = getattr(webview, "FileDialog", None)
        save_dialog = getattr(dialog_enum, "SAVE", getattr(webview, "SAVE_DIALOG", 20))
        result = self._window.create_file_dialog(
            save_dialog,
            save_filename=filename,
            file_types=file_types,
        )
        if not result:
            return None
        if isinstance(result, (list, tuple)):
            return str(result[0]) if result else None
        return str(result)

    def save_text_file(self, filename: str, content: str) -> dict[str, Any]:
        safe_name = _sanitize_filename(filename, "paperlens-export.md")
        ext = Path(safe_name).suffix or ".md"
        try:
            target = self._prompt_save_path(safe_name, _file_types_for_extension(ext))
            if not target:
                return {"saved": False, "cancelled": True}
            target_path = Path(target)
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_text(content or "", encoding="utf-8")
            self._logger.info("Exported text file successfully (%d bytes).", len((content or "").encode("utf-8")))
            return {"saved": True, "path": str(target_path)}
        except Exception as exc:
            self._logger.warning("save_text_file failed: %s", exc)
            return {"saved": False, "error": str(exc)}

    def save_base64_file(self, filename: str, data_b64: str, file_type: str = "png") -> dict[str, Any]:
        ext = (file_type or "").strip().lower().lstrip(".") or Path(filename or "").suffix.lstrip(".") or "png"
        default_name = f"paperlens-diagram.{ext}"
        safe_name = _sanitize_filename(filename, default_name)
        if not Path(safe_name).suffix:
            safe_name = f"{safe_name}.{ext}"
        try:
            payload = (data_b64 or "").strip()
            if "," in payload and payload.lower().startswith("data:"):
                payload = payload.split(",", 1)[1]
            raw_bytes = base64.b64decode(payload, validate=False)
            target = self._prompt_save_path(safe_name, _file_types_for_extension(ext))
            if not target:
                return {"saved": False, "cancelled": True}
            target_path = Path(target)
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_bytes(raw_bytes)
            self._logger.info("Exported binary file (%s, %d bytes).", ext, len(raw_bytes))
            return {"saved": True, "path": str(target_path)}
        except Exception as exc:
            self._logger.warning("save_base64_file failed: %s", exc)
            return {"saved": False, "error": str(exc)}

    def open_data_dir(self) -> dict[str, Any]:
        try:
            ensure_user_data_dirs()
            data_dir = get_user_data_dir()
            if sys.platform == "win32":
                os.startfile(str(data_dir))  # type: ignore[attr-defined]
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(data_dir)])
            else:
                subprocess.Popen(["xdg-open", str(data_dir)])
            return {"ok": True, "opened": True, "path": str(data_dir)}
        except Exception as exc:
            self._logger.warning("open_data_dir failed: %s", exc)
            return {"ok": False, "opened": False, "error": str(exc)}

    def get_runtime_info(self) -> dict[str, Any]:
        return {
            "is_desktop": True,
            "portable_mode": is_portable_mode(),
            "version": APP_VERSION,
        }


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

    storage_dir = get_webview_storage_dir()
    icon_path = get_assets_dir() / "paperlens.ico"
    storage_dir.mkdir(parents=True, exist_ok=True)
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True

    js_api = DesktopJsApi(logger)

    window = webview.create_window(
        title=APP_TITLE,
        url=url,
        js_api=js_api,
        width=1440,
        height=900,
        min_size=(1024, 680),
        resizable=True,
        confirm_close=False,
        text_select=True,
    )
    js_api._bind_window(window)

    def _on_shown() -> None:
        _apply_win32_window_icon(icon_path)

    try:
        window.events.shown += _on_shown
    except Exception:
        pass

    logger.info("Starting pywebview (edgechromium) window -> %s", url)
    webview.start(
        gui="edgechromium",
        private_mode=False,
        storage_path=str(storage_dir),
        icon=str(icon_path) if icon_path.is_file() else None,
    )


def _wait_for_handed_off_edge_window(url: str, logger: logging.Logger) -> None:
    """Keep embedded backend alive if msedge.exe returned quickly due to single-instance handoff."""
    if sys.platform == "win32":
        user32 = ctypes.windll.user32
        hwnd = 0
        probe_deadline = time.monotonic() + 5.0
        while time.monotonic() < probe_deadline:
            hwnd = _find_paperlens_window_hwnd(APP_TITLE_PREFIX)
            if hwnd:
                break
            time.sleep(0.25)

        if hwnd:
            logger.info("Detected handed-off Edge App window (hwnd=%s); keeping backend alive until closed.", hwnd)
            while user32.IsWindow(hwnd) and user32.IsWindowVisible(hwnd):
                time.sleep(0.5)
            logger.info("Handed-off Edge App window closed.")
            return

    logger.warning(
        "Edge returned within 2s and no PaperLens window handle was detected; holding backend via dialog."
    )
    _show_info_box(
        "PaperLens 正在 Edge 窗口中运行",
        (
            f"PaperLens 本地服务已在 {url} 启动，并已交由现有 Microsoft Edge 进程打开窗口。\n\n"
            "请保持此提示框开启以维持本地后端运行；阅读结束后点击「确定」即可安全停止本地服务。"
        ),
    )


def _launch_edge_app_window(url: str, logger: logging.Logger) -> None:
    edge = _find_msedge_executable()
    if not edge:
        raise RuntimeError("未找到可用的 WebView2 或 Microsoft Edge 运行环境，无法打开桌面窗口。")

    edge_profile = get_edge_profile_dir()
    edge_profile.mkdir(parents=True, exist_ok=True)
    cmd = [
        edge,
        f"--app={url}",
        f"--user-data-dir={edge_profile}",
        "--window-size=1440,900",
        "--new-window",
        "--no-first-run",
        "--no-default-browser-check",
    ]
    logger.info("Starting fallback Edge App window -> %s", url)
    start_ts = time.monotonic()
    proc = subprocess.Popen(cmd, cwd=str(get_user_data_dir()))
    proc.wait()
    elapsed = time.monotonic() - start_ts
    if elapsed < 2.0:
        logger.info("msedge.exe returned in %.2fs (likely single-instance handoff).", elapsed)
        _wait_for_handed_off_edge_window(url, logger)


def _run_smoke_server(port: int, logger: logging.Logger) -> int:
    """Headless server mode used by privacy_gate.py --smoke-test to verify isolated startup."""
    ensure_user_data_dirs()
    server = EmbeddedBackendServer(PREFERRED_HOST, port, logger)
    stop_event = threading.Event()

    def _handle_signal(_signum: int, _frame: Any) -> None:
        stop_event.set()

    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _handle_signal)
            except Exception:
                pass

    server.start()
    try:
        while not stop_event.is_set():
            time.sleep(0.1)
    finally:
        server.stop()
    return 0


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--smoke-server", action="store_true", default=False)
    parser.add_argument("--port", type=int, default=0)
    args, _unknown = parser.parse_known_args(argv)
    return args


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    ensure_user_data_dirs()
    log_path = get_logs_dir() / "desktop.log"
    logger = configure_desktop_logging(log_path)
    _set_windows_app_id()
    logger.info("Launching PaperLens Desktop App v%s (portable=%s)...", APP_VERSION, is_portable_mode())

    frontend_index = get_frontend_dist_dir() / "index.html"
    if not frontend_index.is_file():
        msg = (
            "未检测到前端生产构建文件（frontend/dist/index.html）。\n\n"
            "请先在项目 frontend 目录下运行 npm run build，然后再双击桌面 PaperLens 图标启动。"
        )
        logger.error(msg)
        if not args.smoke_server:
            _show_error_box("PaperLens 缺少前端构建产物", msg)
        return 1

    if args.smoke_server:
        port = args.port if args.port > 0 else _pick_free_port(PREFERRED_HOST)
        return _run_smoke_server(port, logger)

    mutex_handle, already_exists = _acquire_single_instance_mutex(SINGLE_INSTANCE_MUTEX_NAME)
    owned_server: EmbeddedBackendServer | None = None
    try:
        if already_exists:
            logger.info("Single-instance mutex already held; attempting to focus existing window.")
            for _ in range(5):
                if _try_focus_existing_window():
                    logger.info("Focused existing PaperLens window; exiting duplicate launcher.")
                    return 0
                time.sleep(0.2)

        existing_port = _find_running_paperlens_port(PREFERRED_HOST)
        if existing_port is not None:
            logger.info("Detected existing PaperLens backend on %s:%d", PREFERRED_HOST, existing_port)
            if _try_focus_existing_window():
                logger.info("Focused existing PaperLens window; exiting duplicate launcher.")
                return 0
            port = existing_port
        else:
            port = _select_stable_port(PREFERRED_HOST, logger)
            owned_server = EmbeddedBackendServer(PREFERRED_HOST, port, logger)
            owned_server.start()

        app_url = f"http://{PREFERRED_HOST}:{port}/"
        if _is_webview2_runtime_installed():
            try:
                _launch_pywebview_window(app_url, logger)
            except Exception as webview_err:
                logger.warning("pywebview unavailable or failed (%s); falling back to Edge App window.", webview_err)
                _launch_edge_app_window(app_url, logger)
        else:
            logger.warning(
                "Edge WebView2 Runtime not detected in Windows registry; launching Edge App fallback directly."
            )
            _launch_edge_app_window(app_url, logger)
        return 0
    except Exception as exc:
        logger.error("Fatal error in PaperLens Desktop App:\n%s", traceback.format_exc())
        _show_error_box(
            "PaperLens 启动失败",
            f"PaperLens 桌面端未能正常启动：\n\n{exc}\n\n详细日志已保存至：\n{log_path}",
        )
        return 1
    finally:
        if owned_server is not None:
            owned_server.stop()
        _release_single_instance_mutex(mutex_handle)


if __name__ == "__main__":
    raise SystemExit(main())

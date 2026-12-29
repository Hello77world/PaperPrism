from __future__ import annotations

import os
import sys
import threading
from pathlib import Path

APP_DIR_NAME = "PaperLens"
PORTABLE_FLAG_NAME = "portable.flag"
PORTABLE_DATA_DIR_NAME = ".paperlens_user_data"

_MIGRATION_LOCK = threading.Lock()
_MIGRATION_CHECKED = False


def is_frozen() -> bool:
    """Return True when running inside a PyInstaller frozen bundle."""
    return bool(getattr(sys, "frozen", False))


def get_app_root() -> Path:
    """Return the read-only application resource root.

    - Frozen (PyInstaller): ``Path(sys._MEIPASS)`` (fallback to executable dir).
    - Source: project root directory containing ``backend/``, ``frontend/``, ``assets/``.
    """
    if is_frozen():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass).resolve()
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def get_executable_dir() -> Path:
    """Return the directory of the executable (frozen) or project root (source)."""
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def get_frontend_dist_dir() -> Path:
    """Return the read-only production frontend build directory."""
    return get_app_root() / "frontend" / "dist"


def get_assets_dir() -> Path:
    """Return the read-only static assets directory."""
    return get_app_root() / "assets"


def _get_explicit_env_data_dir() -> Path | None:
    for env_name in ("PAPERLENS_DATA_DIR", "PAPER_APP_DATA_DIR"):
        raw = os.getenv(env_name, "").strip()
        if raw:
            return Path(raw).expanduser().resolve()
    return None


def _is_truthy_env(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


def is_portable_mode() -> bool:
    """Return True when portable isolated mode is active (and not overridden by env data dir)."""
    if _get_explicit_env_data_dir() is not None:
        return False
    if _is_truthy_env("PAPERLENS_PORTABLE"):
        return True
    try:
        return (get_executable_dir() / PORTABLE_FLAG_NAME).is_file()
    except OSError:
        return False


def get_user_data_dir() -> Path:
    """Resolve the writable user-data directory with strict isolation from app install dir.

    Priority:
      1. ``PAPERLENS_DATA_DIR`` or ``PAPER_APP_DATA_DIR`` environment variable.
      2. Portable mode (``PAPERLENS_PORTABLE=1`` or ``portable.flag`` beside executable/project root):
         ``<exec_or_project_dir>/.paperlens_user_data``.
      3. Standard per-user OS directory:
         Windows ``%LOCALAPPDATA%\\PaperLens`` (fallback ``~/.local/share/PaperLens``).
    """
    explicit = _get_explicit_env_data_dir()
    if explicit is not None:
        return explicit

    if is_portable_mode():
        return (get_executable_dir() / PORTABLE_DATA_DIR_NAME).resolve()

    if sys.platform == "win32" or os.name == "nt":
        local_app_data = os.getenv("LOCALAPPDATA", "").strip()
        if local_app_data:
            return (Path(local_app_data).expanduser().resolve() / APP_DIR_NAME)

    return (Path.home() / ".local" / "share" / APP_DIR_NAME).resolve()


def get_pdfs_dir() -> Path:
    return get_user_data_dir() / "pdfs"


def get_figures_dir() -> Path:
    return get_user_data_dir() / "figures"


def get_db_path() -> Path:
    return get_user_data_dir() / "papers.db"


def get_secrets_path() -> Path:
    return get_user_data_dir() / "secrets.dpapi"


def get_logs_dir() -> Path:
    return get_user_data_dir() / "logs"


def get_webview_storage_dir() -> Path:
    return get_user_data_dir() / "webview_storage"


def get_edge_profile_dir() -> Path:
    return get_user_data_dir() / "edge_app_profile"


def _rewrite_migrated_pdf_paths(db_file: Path, legacy_pdfs_dir: Path, new_pdfs_dir: Path) -> None:
    """Update stored pdf_path rows inside the migrated SQLite DB to point to the new data dir."""
    if not db_file.is_file():
        return
    try:
        import sqlite3

        legacy_resolved = legacy_pdfs_dir.resolve()
        new_resolved = new_pdfs_dir.resolve()
        conn = sqlite3.connect(str(db_file), timeout=10.0)
        try:
            cur = conn.execute("SELECT id, pdf_path FROM papers")
            rows = cur.fetchall()
            updates: list[tuple[str, str]] = []
            for paper_id, raw_path in rows:
                if not raw_path:
                    continue
                try:
                    p = Path(raw_path).resolve()
                    rel = p.relative_to(legacy_resolved)
                except (ValueError, OSError):
                    continue
                candidate = new_resolved / rel
                if candidate.exists():
                    updates.append((str(candidate), paper_id))
            if updates:
                conn.executemany("UPDATE papers SET pdf_path = ? WHERE id = ?", updates)
                conn.commit()
        finally:
            conn.close()
    except Exception:
        # Never block startup if legacy schema differs or DB is busy
        return


def migrate_legacy_dev_data_if_needed() -> bool:
    """One-time non-destructive copy of legacy ``backend/data`` into standard user data dir.

    Safety invariants:
      - NEVER runs in frozen mode.
      - NEVER runs when ``PAPERLENS_DATA_DIR`` / ``PAPER_APP_DATA_DIR`` is set.
      - NEVER runs in portable mode.
      - NEVER overwrites an existing ``papers.db`` in the target user data dir.
    """
    global _MIGRATION_CHECKED
    if is_frozen():
        return False
    if _get_explicit_env_data_dir() is not None:
        return False
    if _MIGRATION_CHECKED:
        return False
    if is_portable_mode():
        return False

    with _MIGRATION_LOCK:
        target_dir = get_user_data_dir()
        target_db = target_dir / "papers.db"
        if target_db.exists():
            _MIGRATION_CHECKED = True
            return False

        legacy_dir = get_app_root() / "backend" / "data"
        legacy_db = legacy_dir / "papers.db"
        if not legacy_db.is_file():
            _MIGRATION_CHECKED = True
            return False

        try:
            if legacy_dir.resolve() == target_dir.resolve():
                _MIGRATION_CHECKED = True
                return False
        except OSError:
            return False

        if _MIGRATION_CHECKED:
            return False

        try:
            import shutil

            target_dir.mkdir(parents=True, exist_ok=True)
            for db_sidecar in ("papers.db", "papers.db-wal", "papers.db-shm"):
                src_file = legacy_dir / db_sidecar
                if src_file.is_file():
                    shutil.copy2(src_file, target_dir / db_sidecar)

            for sub_name in ("pdfs", "figures"):
                src_sub = legacy_dir / sub_name
                if src_sub.is_dir():
                    shutil.copytree(src_sub, target_dir / sub_name, dirs_exist_ok=True)

            _rewrite_migrated_pdf_paths(
                target_db,
                legacy_dir / "pdfs",
                target_dir / "pdfs",
            )
            _MIGRATION_CHECKED = True
            return True
        except Exception:
            _MIGRATION_CHECKED = True
            return False


def ensure_user_data_dirs() -> None:
    """Ensure writable runtime directories exist (triggering safe dev migration if applicable)."""
    migrate_legacy_dev_data_if_needed()
    get_user_data_dir().mkdir(parents=True, exist_ok=True)
    get_pdfs_dir().mkdir(parents=True, exist_ok=True)
    get_figures_dir().mkdir(parents=True, exist_ok=True)
    get_logs_dir().mkdir(parents=True, exist_ok=True)


def load_runtime_dotenv() -> list[Path]:
    """Load optional ``.env`` files without overriding existing process environment variables.

    Security invariant:
      - In frozen mode, ONLY ``<user_data_dir>/.env`` is ever consulted; the application
        installation directory is NEVER read for ``.env`` files.
      - In source dev mode, ``<user_data_dir>/.env`` is checked first, followed by
        ``backend/.env`` and ``<project_root>/.env`` for backward compatibility.
    """
    candidates: list[Path] = [get_user_data_dir() / ".env"]
    if not is_frozen():
        app_root = get_app_root()
        candidates.extend(
            [
                app_root / "backend" / ".env",
                app_root / ".env",
            ]
        )

    loaded: list[Path] = []
    seen: set[Path] = set()
    dotenv_loader = None
    for env_path in candidates:
        try:
            resolved = env_path.resolve()
        except OSError:
            continue
        if resolved in seen:
            continue
        seen.add(resolved)
        if resolved.is_file():
            if dotenv_loader is None:
                from dotenv import load_dotenv as dotenv_loader
            dotenv_loader(resolved, override=False)
            loaded.append(resolved)
    return loaded

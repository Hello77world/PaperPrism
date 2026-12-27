from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent

# Load .env from backend/.env first, then project root .env (without overriding already set env vars)
load_dotenv(BACKEND_DIR / ".env", override=False)
load_dotenv(PROJECT_ROOT / ".env", override=False)


def get_data_dir() -> Path:
    env_dir = os.getenv("PAPER_APP_DATA_DIR")
    if env_dir:
        return Path(env_dir).resolve()
    return BACKEND_DIR / "data"


def get_pdfs_dir() -> Path:
    return get_data_dir() / "pdfs"


def get_figures_dir() -> Path:
    return get_data_dir() / "figures"


def get_db_path() -> Path:
    return get_data_dir() / "papers.db"


def ensure_data_dirs() -> None:
    get_data_dir().mkdir(parents=True, exist_ok=True)
    get_pdfs_dir().mkdir(parents=True, exist_ok=True)
    get_figures_dir().mkdir(parents=True, exist_ok=True)


# Default LLM provider endpoints & models
PROVIDER_DEFAULTS: dict[str, dict[str, str | bool]] = {
    "deepseek": {
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-chat",
        "use_vision": False,
    },
    "gemini": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "model": "gemini-2.5-flash",
        "use_vision": True,
    },
    "openai_compatible": {
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "use_vision": False,
    },
}


def get_env_api_key(provider: str) -> str:
    p = (provider or "").strip().lower()
    if p == "deepseek":
        return os.getenv("DEEPSEEK_API_KEY", "").strip()
    if p == "gemini":
        return os.getenv("GEMINI_API_KEY", "").strip()
    return os.getenv("OPENAI_API_KEY", "").strip()


def has_env_deepseek() -> bool:
    return bool(os.getenv("DEEPSEEK_API_KEY", "").strip())


def has_env_gemini() -> bool:
    return bool(os.getenv("GEMINI_API_KEY", "").strip())

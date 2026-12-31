from __future__ import annotations

import os
from pathlib import Path

from backend.runtime_paths import (
    ensure_user_data_dirs,
    get_app_root,
    get_assets_dir,
    get_db_path,
    get_figures_dir,
    get_frontend_dist_dir,
    get_logs_dir,
    get_pdfs_dir,
    get_user_data_dir,
    is_frozen,
    is_portable_mode,
    load_runtime_dotenv,
)

BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = get_app_root()

# Load .env according to runtime mode:
# - Frozen mode: ONLY <user_data_dir>/.env (never application install directory)
# - Source dev mode: <user_data_dir>/.env -> backend/.env -> <project_root>/.env
load_runtime_dotenv()


def get_data_dir() -> Path:
    return get_user_data_dir()


def ensure_data_dirs() -> None:
    ensure_user_data_dirs()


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

REASONING_EFFORT_PRESETS: tuple[str, ...] = (
    "default",
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
)

# Runtime API token-efficiency budgets:
# - Normal & medium-long papers (up to ~35-40 pages) stay verbatim full-text in chat with prefix caching.
# - Ultra-long papers (> CHAT_FULL_CONTEXT_MAX_CHARS) auto-prune to CHAT_ULTRALONG_PRUNED_MAX_CHARS
#   using a byte-stable static skeleton (TOC/abstract/formulas/tables/conclusion) + relevant page segments.
CHAT_FULL_CONTEXT_MAX_CHARS = 140_000
CHAT_FULL_FALLBACK_MAX_CHARS = 200_000
CHAT_ULTRALONG_PRUNED_MAX_CHARS = 64_000
CHAT_LIGHT_CONTEXT_MAX_CHARS = 32_000

LIGHTWEIGHT_TASK_CONTEXT_BUDGETS: dict[str, int] = {
    "suggested_questions_with_analysis": 8_000,
    "suggested_questions_no_analysis": 18_000,
    "suggested_questions_full": 64_000,
    "revise_summary": 14_000,
    "revise_terms_targeted": 14_000,
    "revise_terms_supplement": 24_000,
    "revise_flow_graph": 26_000,
    "revise_innovations": 26_000,
    "revise_survey_overview": 30_000,
    "revise_auto": 28_000,
    "graph_edit": 24_000,
    "explain_selection": 5_500,
}

LIGHTWEIGHT_TASK_MAX_TOKENS: dict[str, int] = {
    "suggested_questions": 1024,
    "explain_translate": 1536,
    "explain_selection": 2560,
    "revise_summary": 1536,
    "revise_terms_supplement": 2048,
    "revise_terms_revise": 3072,
    "revise_innovations": 3072,
    "revise_flow_graph": 4096,
    "revise_survey_overview": 4096,
    "revise_auto": 5120,
    "graph_edit": 4096,
    "critic_graph": 4096,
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


__all__ = [
    "BACKEND_DIR",
    "CHAT_FULL_CONTEXT_MAX_CHARS",
    "CHAT_FULL_FALLBACK_MAX_CHARS",
    "CHAT_LIGHT_CONTEXT_MAX_CHARS",
    "CHAT_ULTRALONG_PRUNED_MAX_CHARS",
    "LIGHTWEIGHT_TASK_CONTEXT_BUDGETS",
    "LIGHTWEIGHT_TASK_MAX_TOKENS",
    "PROJECT_ROOT",
    "PROVIDER_DEFAULTS",
    "REASONING_EFFORT_PRESETS",
    "ensure_data_dirs",
    "get_assets_dir",
    "get_data_dir",
    "get_db_path",
    "get_env_api_key",
    "get_figures_dir",
    "get_frontend_dist_dir",
    "get_logs_dir",
    "get_pdfs_dir",
    "has_env_deepseek",
    "has_env_gemini",
    "is_frozen",
    "is_portable_mode",
]

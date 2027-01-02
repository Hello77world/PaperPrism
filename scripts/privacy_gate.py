#!/usr/bin/env python3
"""Fail-closed privacy & data-isolation gate for PaperPrism V1.3.

Usage:
  python scripts/privacy_gate.py --mode git
  python scripts/privacy_gate.py --mode release <dir_or_zip>
  python scripts/privacy_gate.py --smoke-test <exe_or_dir_or_zip>
  python scripts/privacy_gate.py --mode release <dir_or_zip> --smoke-test <exe_or_dir_or_zip>
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

REPO_ROOT = Path(__file__).resolve().parent.parent

# Directories / path segments that must NEVER appear in git or release artifacts
FORBIDDEN_DIR_SEGMENTS: frozenset[str] = frozenset(
    {
        "webview_storage",
        "edge_app_profile",
        "ebwebview",
        "logs",
        "_github_refs",
        ".git",
        ".paperprism_user_data",
        ".paperlens_user_data",
        "__pycache__",
        ".pytest_cache",
        ".venv",
        "venv",
        "node_modules",
    }
)

# Relative path prefixes forbidden anywhere (also matched after a top-level archive folder)
FORBIDDEN_PATH_SUBSEQUENCES: tuple[tuple[str, ...], ...] = (
    ("backend", "data"),
)

# Exact filenames forbidden anywhere
FORBIDDEN_EXACT_FILENAMES: frozenset[str] = frozenset(
    {
        ".env",
        "portable.flag",
        "secrets.dpapi",
    }
)

# Allowed exception filenames (case-insensitive)
ALLOWED_ENV_TEMPLATES: frozenset[str] = frozenset(
    {
        ".env.example",
    }
)

# Allowed public CA bundle inside frozen PyInstaller _internal/certifi/
ALLOWED_PUBLIC_CERT_PATHS: tuple[str, ...] = (
    "certifi/cacert.pem",
)

# Forbidden filename glob patterns (case-insensitive)
FORBIDDEN_FILE_GLOBS: tuple[str, ...] = (
    ".env.*",
    "*.env",
    "*.log",
    "*.db",
    "*.db-wal",
    "*.db-shm",
    "*.sqlite",
    "*.sqlite3",
    "*.key",
    "*.pem",
    "*secret*.json",
    "*.dpapi",
    "*.pyc",
    "*.pyo",
)

BINARY_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".exe",
        ".dll",
        ".pyd",
        ".so",
        ".dylib",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".ico",
        ".bmp",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
        ".eot",
        ".pdf",
        ".zip",
        ".7z",
        ".gz",
        ".tar",
        ".bz2",
        ".xz",
        ".lib",
        ".exp",
        ".bin",
        ".dat",
        ".pak",
        ".wasm",
        ".onnx",
    }
)

MAX_TEXT_SCAN_BYTES = 12 * 1024 * 1024  # 12 MB safety cap per text file

# Explicit whitelists for synthetic test fixtures (git mode) and frontend storage key constant
TEST_KEY_WHITELIST_GLOBS: tuple[str, ...] = (
    "backend/tests/*",
    "backend/tests/**/*",
)

STORAGE_KEY_NAME_WHITELIST_GLOBS: tuple[str, ...] = (
    "frontend/src/lib/settings.ts",
    "*/frontend/src/lib/settings.ts",
    "frontend/dist/assets/*.js",
    "*/frontend/dist/assets/*.js",
    "_internal/frontend/dist/assets/*.js",
    "*/_internal/frontend/dist/assets/*.js",
)

# Constructed dynamically so this file never embeds literal personal paths
_DEV_WORKSPACE_TAG = "codex" + "_software"
_WIN_USERS_REGEX = r"(?i)C:[\\/]+" + "Users" + r"[\\/]+"
_DEV_WORKSPACE_REGEX = r"(?i)[A-Z]:[\\/]+" + _DEV_WORKSPACE_TAG
_LOCAL_STORAGE_PROFILE_KEY = "paperprism_llm_" + "profiles_v2"
_LEGACY_LOCAL_STORAGE_PROFILE_KEY = "paperlens_llm_" + "profiles_v2"


@dataclass(frozen=True)
class Finding:
    category: str
    path: str
    detail: str
    line: int | None = None

    def format(self) -> str:
        loc = f"{self.path}:{self.line}" if self.line is not None else self.path
        return f"  [{self.category}] {loc} -> {self.detail}"


@dataclass(frozen=True)
class TextRule:
    name: str
    pattern: re.Pattern[str]
    allow_in_tests: bool = False
    allow_in_storage_key_whitelist: bool = False


def _build_text_rules() -> list[TextRule]:
    rules: list[TextRule] = [
        TextRule(
            name="api_key_sk",
            pattern=re.compile(r"\bsk-[A-Za-z0-9_\-]{16,}\b"),
            allow_in_tests=True,
        ),
        TextRule(
            name="api_key_gemini",
            pattern=re.compile(r"\bAIza[0-9A-Za-z_\-]{20,}\b"),
            allow_in_tests=True,
        ),
        TextRule(
            name="github_token",
            pattern=re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b"),
            allow_in_tests=True,
        ),
        TextRule(
            name="bearer_token",
            pattern=re.compile(r"(?i)\bBearer\s+[A-Za-z0-9_\-\.]{16,}\b"),
            allow_in_tests=True,
        ),
        TextRule(
            name="localstorage_profiles_dump",
            pattern=re.compile(
                f"{re.escape(_LOCAL_STORAGE_PROFILE_KEY)}|{re.escape(_LEGACY_LOCAL_STORAGE_PROFILE_KEY)}"
            ),
            allow_in_tests=True,
            allow_in_storage_key_whitelist=True,
        ),
        TextRule(
            name="windows_user_path",
            pattern=re.compile(_WIN_USERS_REGEX),
            allow_in_tests=False,
        ),
        TextRule(
            name="dev_workspace_path",
            pattern=re.compile(_DEV_WORKSPACE_REGEX),
            allow_in_tests=False,
        ),
    ]

    username = (os.environ.get("USERNAME") or os.environ.get("USER") or "").strip()
    generic_names = {"user", "admin", "administrator", "root", "runner", "builder", "system", "default", "guest"}
    if len(username) >= 3 and username.lower() not in generic_names:
        rules.append(
            TextRule(
                name="current_username_path",
                pattern=re.compile(rf"(?i)[\\/]Users[\\/]+{re.escape(username)}(?:[\\/]|$|\b)"),
                allow_in_tests=False,
            )
        )
        rules.append(
            TextRule(
                name="current_username_token",
                pattern=re.compile(rf"(?<![A-Za-z0-9_]){re.escape(username)}(?![A-Za-z0-9_])"),
                allow_in_tests=False,
            )
        )
    return rules


def _normalize_rel_path(rel_path: str) -> str:
    return rel_path.replace("\\", "/").lstrip("./")


def _matches_any_glob(rel_posix: str, globs: Iterable[str]) -> bool:
    return any(fnmatch.fnmatch(rel_posix, g) for g in globs)


def _is_third_party_site_package(rel_posix: str) -> bool:
    """Return True only for upstream PyPI packages inside bundled runtime/Lib/site-packages/."""
    lower = _normalize_rel_path(rel_posix).lower()
    return lower.startswith("runtime/lib/site-packages/") or "/runtime/lib/site-packages/" in lower


def _check_path_blacklist(rel_posix: str) -> list[Finding]:
    findings: list[Finding] = []
    norm = _normalize_rel_path(rel_posix)
    parts = [p for p in norm.split("/") if p]
    if not parts:
        return findings

    lower_parts = [p.lower() for p in parts]
    filename_lower = lower_parts[-1]
    in_third_party_pkg = _is_third_party_site_package(norm)

    # 1. Forbidden directory segments (allow upstream Python module package named 'logs', e.g. opentelemetry/logs)
    for seg in lower_parts[:-1]:
        if seg in FORBIDDEN_DIR_SEGMENTS:
            if in_third_party_pkg and seg == "logs":
                continue
            findings.append(Finding("BLACKLIST_DIR", norm, f"Forbidden directory segment '{seg}'"))
            return findings
    if filename_lower in FORBIDDEN_DIR_SEGMENTS:
        if not (in_third_party_pkg and filename_lower == "logs"):
            findings.append(Finding("BLACKLIST_DIR", norm, f"Forbidden path '{filename_lower}'"))
            return findings

    # 2. Forbidden nested subsequences (e.g. backend/data)
    for subseq in FORBIDDEN_PATH_SUBSEQUENCES:
        sub_len = len(subseq)
        for idx in range(len(lower_parts) - sub_len + 1):
            if tuple(lower_parts[idx : idx + sub_len]) == subseq:
                findings.append(Finding("BLACKLIST_PATH", norm, f"Forbidden runtime path '{'/'.join(subseq)}'"))
                return findings

    # 3. Allowed exceptions (.env.example, certifi/cacert.pem)
    if filename_lower in ALLOWED_ENV_TEMPLATES:
        return findings
    if any(norm.lower().endswith(allowed) for allowed in ALLOWED_PUBLIC_CERT_PATHS):
        return findings

    # 4. Forbidden exact filenames
    if filename_lower in FORBIDDEN_EXACT_FILENAMES:
        findings.append(Finding("BLACKLIST_FILE", norm, f"Forbidden sensitive file '{filename_lower}'"))
        return findings

    # 5. Forbidden filename globs
    for pattern in FORBIDDEN_FILE_GLOBS:
        if fnmatch.fnmatch(filename_lower, pattern):
            findings.append(Finding("BLACKLIST_FILE", norm, f"Filename matches forbidden pattern '{pattern}'"))
            return findings

    return findings


def _is_binary_bytes(sample: bytes) -> bool:
    return b"\x00" in sample[:8192]


def _scan_text_content(
    rel_posix: str,
    raw_bytes: bytes,
    rules: list[TextRule],
    *,
    mode: str,
) -> list[Finding]:
    norm = _normalize_rel_path(rel_posix)
    ext = Path(norm).suffix.lower()
    if ext in BINARY_EXTENSIONS:
        return []
    if len(raw_bytes) > MAX_TEXT_SCAN_BYTES:
        return []
    if _is_binary_bytes(raw_bytes):
        return []

    try:
        text = raw_bytes.decode("utf-8", errors="ignore")
    except Exception:
        return []

    is_test_file = mode == "git" and _matches_any_glob(norm, TEST_KEY_WHITELIST_GLOBS)
    is_storage_key_whitelisted = _matches_any_glob(norm, STORAGE_KEY_NAME_WHITELIST_GLOBS)
    in_third_party_pkg = mode == "release" and _is_third_party_site_package(norm)

    findings: list[Finding] = []
    # For single-line minified JS bundles, avoid scanning huge line splits redundantly
    lines = text.splitlines()
    for rule in rules:
        if rule.allow_in_tests and is_test_file:
            continue
        if rule.allow_in_storage_key_whitelist and is_storage_key_whitelisted:
            continue
        # Third-party PyPI wheels may include generic home-path docstring examples or common first names
        if in_third_party_pkg and rule.name in {"windows_user_path", "current_username_token"}:
            continue

        for line_no, line_text in enumerate(lines, start=1):
            match = rule.pattern.search(line_text)
            if match:
                snippet = match.group(0)
                if len(snippet) > 36:
                    snippet = snippet[:12] + "..." + snippet[-6:]
                findings.append(
                    Finding(
                        category="SENSITIVE_CONTENT",
                        path=norm,
                        line=line_no,
                        detail=f"Matched rule '{rule.name}' ({snippet})",
                    )
                )
                # Report at most 3 matches per rule per file to keep output concise
                if sum(1 for f in findings if f.path == norm and rule.name in f.detail) >= 3:
                    break
    return findings


def scan_git_repository(repo_root: Path) -> tuple[int, list[Finding]]:
    """Scan all git-tracked files in ``repo_root``."""
    proc = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=str(repo_root),
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git ls-files failed (code {proc.returncode}): {err}")

    rel_paths = [p for p in proc.stdout.decode("utf-8", errors="replace").split("\x00") if p]
    rules = _build_text_rules()
    findings: list[Finding] = []
    scanned = 0

    for rel in rel_paths:
        norm = _normalize_rel_path(rel)
        findings.extend(_check_path_blacklist(norm))
        abs_path = repo_root / rel
        if abs_path.is_file():
            scanned += 1
            try:
                raw = abs_path.read_bytes()
            except OSError as exc:
                findings.append(Finding("IO_ERROR", norm, f"Unable to read file: {exc}"))
                continue
            findings.extend(_scan_text_content(norm, raw, rules, mode="git"))

    return scanned, findings


def scan_release_directory(target_dir: Path) -> tuple[int, list[Finding]]:
    """Fail-closed scan of an unpacked release directory."""
    if not target_dir.is_dir():
        raise FileNotFoundError(f"Release directory does not exist: {target_dir}")

    rules = _build_text_rules()
    findings: list[Finding] = []
    scanned = 0

    for root, dirs, files in os.walk(target_dir):
        root_path = Path(root)
        # Check directories themselves so empty forbidden dirs (e.g. backend/data/, logs/) are caught!
        for dname in list(dirs):
            rel_dir = (root_path / dname).relative_to(target_dir).as_posix()
            dir_findings = _check_path_blacklist(rel_dir)
            if dir_findings:
                findings.extend(dir_findings)
                # Still walk or prune? Pruning avoids noisy duplicate findings inside huge .venv/node_modules
                if dname.lower() in {".venv", "venv", "node_modules", ".git"}:
                    dirs.remove(dname)

        for fname in files:
            abs_file = root_path / fname
            rel_file = abs_file.relative_to(target_dir).as_posix()
            scanned += 1
            findings.extend(_check_path_blacklist(rel_file))
            if abs_file.suffix.lower() in BINARY_EXTENSIONS:
                continue
            try:
                raw = abs_file.read_bytes()
            except OSError as exc:
                findings.append(Finding("IO_ERROR", rel_file, f"Unable to read file: {exc}"))
                continue
            findings.extend(_scan_text_content(rel_file, raw, rules, mode="release"))

    return scanned, findings


def scan_release_zip(zip_path: Path) -> tuple[int, list[Finding]]:
    """Fail-closed scan of a release ZIP archive."""
    if not zip_path.is_file():
        raise FileNotFoundError(f"Release archive does not exist: {zip_path}")

    rules = _build_text_rules()
    findings: list[Finding] = []
    scanned = 0

    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            norm = _normalize_rel_path(info.filename)
            if not norm:
                continue
            if info.is_dir():
                findings.extend(_check_path_blacklist(norm.rstrip("/")))
                continue
            scanned += 1
            findings.extend(_check_path_blacklist(norm))
            if Path(norm).suffix.lower() in BINARY_EXTENSIONS:
                continue
            try:
                raw = zf.read(info)
            except Exception as exc:
                findings.append(Finding("ZIP_ERROR", norm, f"Unable to read zip entry: {exc}"))
                continue
            findings.extend(_scan_text_content(norm, raw, rules, mode="release"))

    return scanned, findings


def _snapshot_tree(root: Path) -> dict[str, tuple[int, int]]:
    snap: dict[str, tuple[int, int]] = {}
    for dirpath, _dirnames, filenames in os.walk(root):
        base = Path(dirpath)
        for fname in filenames:
            p = base / fname
            rel = p.relative_to(root).as_posix()
            st = p.stat()
            snap[rel] = (st.st_size, st.st_mtime_ns)
    return snap


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _locate_smoke_target(base_dir: Path) -> tuple[list[str], Path]:
    """Resolve command and release root directory for smoke testing."""
    # 1. Bundled Embeddable Python runtime (runtime/python.exe + desktop_app.py) in dir or nested 1 level
    direct_runtime_py = base_dir / "runtime" / "python.exe"
    direct_py = base_dir / "desktop_app.py"
    if direct_runtime_py.is_file() and direct_py.is_file():
        return [str(direct_runtime_py), "-B", str(direct_py)], base_dir
    for child_runtime_py in base_dir.glob("*/runtime/python.exe"):
        candidate_dir = child_runtime_py.parent.parent
        candidate_entry = candidate_dir / "desktop_app.py"
        if child_runtime_py.is_file() and candidate_entry.is_file():
            return [str(child_runtime_py), "-B", str(candidate_entry)], candidate_dir

    # 2. Direct PaperPrism.exe in dir or nested 1 level
    direct_exe = base_dir / "PaperPrism.exe"
    if direct_exe.is_file():
        return [str(direct_exe)], base_dir
    for child_exe in base_dir.glob("*/PaperPrism.exe"):
        if child_exe.is_file():
            return [str(child_exe)], child_exe.parent

    # 3. Source bundle desktop_app.py in dir or nested 1 level
    if direct_py.is_file():
        return [sys.executable, "-B", str(direct_py)], base_dir
    for child_py in base_dir.glob("*/desktop_app.py"):
        if child_py.is_file():
            return [sys.executable, "-B", str(child_py)], child_py.parent

    raise FileNotFoundError(
        f"No bundled runtime, PaperPrism.exe, or desktop_app.py found under smoke-test target: {base_dir}"
    )


def run_smoke_test(target: Path) -> list[Finding]:
    """Boot release artifact in an isolated temp data dir and verify zero env leaks & zero dir writes."""
    findings: list[Finding] = []
    if not target.exists():
        return [Finding("SMOKE_ERROR", str(target), "Smoke test target does not exist")]

    with tempfile.TemporaryDirectory(prefix="paperprism_smoke_data_") as tmp_data_str:
        with tempfile.TemporaryDirectory(prefix="paperprism_smoke_stage_") as tmp_stage_str:
            tmp_data = Path(tmp_data_str)
            tmp_stage = Path(tmp_stage_str)

            if target.is_file() and target.suffix.lower() == ".zip":
                with zipfile.ZipFile(target, "r") as zf:
                    zf.extractall(tmp_stage)
                cmd_base, release_dir = _locate_smoke_target(tmp_stage)
            elif target.is_file() and target.suffix.lower() == ".exe":
                release_dir = target.parent
                cmd_base = [str(target)]
            elif target.is_dir():
                cmd_base, release_dir = _locate_smoke_target(target)
            else:
                return [Finding("SMOKE_ERROR", str(target), "Unsupported smoke-test target type")]

            before_snapshot = _snapshot_tree(release_dir)
            port = _pick_free_port()
            cmd = [*cmd_base, "--smoke-server", "--port", str(port)]

            env = os.environ.copy()
            for secret_var in (
                "DEEPSEEK_API_KEY",
                "GEMINI_API_KEY",
                "OPENAI_API_KEY",
                "PAPER_APP_DATA_DIR",
                "PAPERLENS_DATA_DIR",
                "PAPERLENS_PORTABLE",
                "PAPERPRISM_PORTABLE",
            ):
                env.pop(secret_var, None)
            env["PAPERPRISM_DATA_DIR"] = str(tmp_data)
            env["PYTHONDONTWRITEBYTECODE"] = "1"

            proc = subprocess.Popen(
                cmd,
                cwd=str(release_dir),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

            no_proxy_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            health_url = f"http://127.0.0.1:{port}/api/health"
            root_url = f"http://127.0.0.1:{port}/"
            health_payload: dict[str, object] | None = None

            try:
                deadline = time.monotonic() + 60.0
                while time.monotonic() < deadline:
                    if proc.poll() is not None:
                        stdout_out, stderr_out = proc.communicate(timeout=3)
                        detail = (
                            f"Process exited prematurely with code {proc.returncode}. "
                            f"stderr={stderr_out.decode('utf-8', errors='replace')[:400]!r}"
                        )
                        findings.append(Finding("SMOKE_CRASH", str(release_dir), detail))
                        return findings
                    try:
                        with no_proxy_opener.open(health_url, timeout=1.0) as resp:
                            if resp.status == 200:
                                health_payload = json.loads(resp.read().decode("utf-8"))
                                break
                    except Exception:
                        time.sleep(0.2)

                if health_payload is None:
                    findings.append(Finding("SMOKE_TIMEOUT", str(release_dir), f"Timed out waiting for {health_url}"))
                    return findings

                if health_payload.get("status") != "ok":
                    findings.append(
                        Finding("SMOKE_HEALTH", str(release_dir), f"Unexpected /api/health status: {health_payload}")
                    )
                if health_payload.get("has_env_deepseek") is not False:
                    findings.append(
                        Finding(
                            "SMOKE_ENV_LEAK",
                            str(release_dir),
                            f"Expected has_env_deepseek=false, got {health_payload.get('has_env_deepseek')!r}",
                        )
                    )
                if health_payload.get("has_env_gemini") is not False:
                    findings.append(
                        Finding(
                            "SMOKE_ENV_LEAK",
                            str(release_dir),
                            f"Expected has_env_gemini=false, got {health_payload.get('has_env_gemini')!r}",
                        )
                    )

                # Verify production SPA index.html is actually served
                try:
                    with no_proxy_opener.open(root_url, timeout=2.0) as resp:
                        body = resp.read().decode("utf-8", errors="ignore")
                        if resp.status != 200 or "PaperPrism" not in body:
                            findings.append(
                                Finding("SMOKE_SPA", str(release_dir), f"Root SPA check failed (status={resp.status})")
                            )
                except Exception as exc:
                    findings.append(Finding("SMOKE_SPA", str(release_dir), f"Root SPA request failed: {exc}"))

                # Verify static demo JSON assets are bundled and actually loadable via backend endpoints
                manifest_candidates = (
                    release_dir / "packaging_manifest.json",
                    release_dir / "_internal" / "packaging_manifest.json",
                    REPO_ROOT / "packaging_manifest.json",
                )
                expected_demo_ids = ["demo-gsca-v1", "demo-biomed-v1", "demo-econ-v1"]
                for mp in manifest_candidates:
                    if mp.is_file():
                        try:
                            m_data = json.loads(mp.read_text(encoding="utf-8"))
                            ids = m_data.get("demo_required_ids")
                            if isinstance(ids, list) and ids:
                                expected_demo_ids = [str(x) for x in ids]
                                break
                        except Exception:
                            pass

                demo_data_candidates = (
                    release_dir / "backend" / "services" / "demo_data",
                    release_dir / "_internal" / "backend" / "services" / "demo_data",
                )
                demo_data_dir = next((d for d in demo_data_candidates if d.is_dir()), None)
                if demo_data_dir is None:
                    findings.append(
                        Finding(
                            "SMOKE_DEMO_DATA",
                            str(release_dir),
                            "Bundled backend/services/demo_data directory is missing from release artifact",
                        )
                    )
                else:
                    json_files = sorted(demo_data_dir.glob("*.json"))
                    if len(json_files) < len(expected_demo_ids):
                        findings.append(
                            Finding(
                                "SMOKE_DEMO_DATA",
                                str(demo_data_dir),
                                f"Expected >= {len(expected_demo_ids)} demo JSON files, found {len(json_files)}",
                            )
                        )
                    else:
                        for jf in json_files:
                            try:
                                json.loads(jf.read_text(encoding="utf-8"))
                            except Exception as exc:
                                findings.append(
                                    Finding("SMOKE_DEMO_DATA", str(jf), f"Invalid demo JSON file: {exc}")
                                )

                demos_list_url = f"http://127.0.0.1:{port}/api/papers/demos"
                try:
                    with no_proxy_opener.open(demos_list_url, timeout=4.0) as resp:
                        demos_payload = json.loads(resp.read().decode("utf-8"))
                    if resp.status != 200 or not isinstance(demos_payload, list):
                        findings.append(
                            Finding("SMOKE_DEMO_API", str(release_dir), f"Unexpected /api/papers/demos response: {demos_payload!r}")
                        )
                    else:
                        returned_ids = {str(item.get("id", "")) for item in demos_payload if isinstance(item, dict)}
                        missing_ids = [did for did in expected_demo_ids if did not in returned_ids]
                        if missing_ids:
                            findings.append(
                                Finding(
                                    "SMOKE_DEMO_API",
                                    str(release_dir),
                                    f"/api/papers/demos missing expected demo IDs: {missing_ids}",
                                )
                            )
                except Exception as exc:
                    findings.append(Finding("SMOKE_DEMO_API", str(release_dir), f"/api/papers/demos failed: {exc}"))

                primary_demo_id = expected_demo_ids[0]
                demo_load_url = f"http://127.0.0.1:{port}/api/papers/demo"
                try:
                    req = urllib.request.Request(
                        demo_load_url,
                        data=json.dumps({"demo_id": primary_demo_id}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with no_proxy_opener.open(req, timeout=10.0) as resp:
                        load_payload = json.loads(resp.read().decode("utf-8"))
                    if resp.status != 200 or load_payload.get("id") != primary_demo_id:
                        findings.append(
                            Finding(
                                "SMOKE_DEMO_LOAD",
                                str(release_dir),
                                f"POST /api/papers/demo failed for {primary_demo_id}: {load_payload!r}",
                            )
                        )
                    else:
                        detail_url = f"http://127.0.0.1:{port}/api/papers/{primary_demo_id}"
                        with no_proxy_opener.open(detail_url, timeout=6.0) as dresp:
                            detail_payload = json.loads(dresp.read().decode("utf-8"))
                        analysis = detail_payload.get("analysis") if isinstance(detail_payload, dict) else None
                        nodes = (
                            analysis.get("architecture_graph", {}).get("nodes", [])
                            if isinstance(analysis, dict)
                            else []
                        )
                        innovations = analysis.get("innovations", []) if isinstance(analysis, dict) else []
                        if not nodes or not innovations:
                            findings.append(
                                Finding(
                                    "SMOKE_DEMO_LOAD",
                                    str(release_dir),
                                    f"Loaded demo {primary_demo_id} missing graph nodes ({len(nodes)}) or innovations ({len(innovations)})",
                                )
                            )
                except Exception as exc:
                    findings.append(
                        Finding("SMOKE_DEMO_LOAD", str(release_dir), f"Demo paper runtime load check failed: {exc}")
                    )
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=4)

            # Verify zero writes to the release directory itself
            after_snapshot = _snapshot_tree(release_dir)
            created = sorted(set(after_snapshot.keys()) - set(before_snapshot.keys()))
            modified = sorted(
                k for k in set(after_snapshot.keys()) & set(before_snapshot.keys()) if after_snapshot[k] != before_snapshot[k]
            )
            deleted = sorted(set(before_snapshot.keys()) - set(after_snapshot.keys()))

            for rel in created:
                findings.append(Finding("SMOKE_DIR_WRITE", rel, "Unexpected file created inside release directory"))
            for rel in modified:
                findings.append(Finding("SMOKE_DIR_WRITE", rel, "Unexpected file modified inside release directory"))
            for rel in deleted:
                findings.append(Finding("SMOKE_DIR_WRITE", rel, "Unexpected file deleted inside release directory"))

            # Verify isolated PAPERPRISM_DATA_DIR actually received DB and desktop log
            if not (tmp_data / "papers.db").is_file():
                findings.append(
                    Finding("SMOKE_ISOLATION", str(tmp_data), "papers.db was not created inside PAPERPRISM_DATA_DIR")
                )
            if not (tmp_data / "logs" / "desktop.log").is_file():
                findings.append(
                    Finding(
                        "SMOKE_ISOLATION",
                        str(tmp_data),
                        "logs/desktop.log was not created inside PAPERPRISM_DATA_DIR",
                    )
                )

    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PaperPrism V1.3 Fail-Closed Privacy & Isolation Gate")
    parser.add_argument(
        "--mode",
        choices=("git", "release"),
        default=None,
        help="Scan mode: 'git' scans tracked repository files; 'release' scans a release directory or ZIP.",
    )
    parser.add_argument(
        "target",
        nargs="?",
        default=None,
        help="Target path for --mode release (directory or .zip archive). Optional for --mode git.",
    )
    parser.add_argument(
        "--smoke-test",
        dest="smoke_test",
        default=None,
        help="Run isolated startup smoke test against a built .exe, release dir, or .zip archive.",
    )
    args = parser.parse_args(argv)

    if args.mode is None and args.smoke_test is None:
        parser.error("Must specify --mode {git,release} and/or --smoke-test <path>.")

    all_findings: list[Finding] = []

    try:
        if args.mode == "git":
            repo_dir = Path(args.target).resolve() if args.target else REPO_ROOT
            scanned, findings = scan_git_repository(repo_dir)
            print(f"[privacy_gate] mode=git scanned={scanned} files -> {len(findings)} violation(s)")
            all_findings.extend(findings)

        elif args.mode == "release":
            if not args.target:
                parser.error("--mode release requires a <path> (directory or .zip archive).")
            target_path = Path(args.target).resolve()
            if target_path.is_file() and target_path.suffix.lower() == ".zip":
                scanned, findings = scan_release_zip(target_path)
            else:
                scanned, findings = scan_release_directory(target_path)
            print(f"[privacy_gate] mode=release target={target_path.name} scanned={scanned} files -> {len(findings)} violation(s)")
            all_findings.extend(findings)

        if args.smoke_test:
            smoke_path = Path(args.smoke_test).resolve()
            smoke_findings = run_smoke_test(smoke_path)
            print(f"[privacy_gate] smoke-test target={smoke_path.name} -> {len(smoke_findings)} violation(s)")
            all_findings.extend(smoke_findings)
    except Exception as exc:
        print(f"[privacy_gate] ERROR: {exc}", file=sys.stderr)
        return 2

    if all_findings:
        print("[privacy_gate] FAILED — privacy / isolation violations detected:", file=sys.stderr)
        for item in all_findings:
            print(item.format(), file=sys.stderr)
        return 1

    print("[privacy_gate] PASSED — zero privacy or isolation violations detected.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

from __future__ import annotations

import json
import re
from pathlib import Path

from backend.main import app
from backend.runtime_paths import get_app_version
from backend.services.demo_paper import _load_demo_payload, list_available_demos

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def test_single_version_source_across_repo() -> None:
    manifest = json.loads((REPO_ROOT / "packaging_manifest.json").read_text(encoding="utf-8"))
    expected_version = str(manifest["version"]).strip()
    assert expected_version, "packaging_manifest.json must declare a non-empty version"

    assert get_app_version() == expected_version
    assert app.version == expected_version

    frontend_pkg = json.loads((REPO_ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    assert frontend_pkg["version"] == expected_version

    iss_text = (REPO_ROOT / "installer" / "paperprism.iss").read_text(encoding="utf-8")
    match = re.search(r'#define\s+AppVersion\s+"([^"]+)"', iss_text)
    assert match is not None, "installer/paperprism.iss missing default AppVersion define"
    assert match.group(1) == expected_version
    assert 'AppUserModelID: "PaperPrism.Desktop.V{#AppVersion}"' in iss_text

    import desktop_app
    from backend.services import paper_importer

    desktop_src = (REPO_ROOT / "desktop_app.py").read_text(encoding="utf-8")
    assert "APP_VERSION = get_app_version()" in desktop_src
    assert desktop_app.APP_USER_MODEL_ID == f"PaperPrism.Desktop.V{expected_version}"
    assert paper_importer._USER_AGENT.startswith(f"PaperPrism/{expected_version} ")


def test_packaging_manifest_whitelists_and_demo_json_assets_exist() -> None:
    manifest = json.loads((REPO_ROOT / "packaging_manifest.json").read_text(encoding="utf-8"))

    for key in (
        "backend_root_files",
        "installer_root_files",
        "portable_source_root_files",
        "portable_source_scripts",
    ):
        for rel in manifest[key]:
            assert (REPO_ROOT / rel).is_file(), f"Missing whitelisted file in {key}: {rel}"

    for pkg_dir in manifest["backend_packages"]:
        p = REPO_ROOT / pkg_dir
        assert p.is_dir(), f"Missing whitelisted backend package directory: {pkg_dir}"
        assert any(p.rglob("*.py")), f"No Python files found in {pkg_dir}"

    for static_dir in manifest["static_data_dirs"]:
        src = REPO_ROOT / static_dir["src"]
        glob_pat = static_dir.get("glob", "*")
        min_files = int(static_dir.get("required_min_files", 1))
        matched = list(src.glob(glob_pat))
        assert len(matched) >= min_files, (
            f"Expected >= {min_files} files matching {glob_pat!r} in {src}, found {len(matched)}"
        )

    demos = list_available_demos()
    available_ids = {d.id for d in demos}
    for req_id in manifest["demo_required_ids"]:
        assert req_id in available_ids, f"Demo ID {req_id} missing from list_available_demos()"
        payload = _load_demo_payload(req_id)
        analysis = payload.get("analysis") or {}
        assert len(analysis.get("architecture_graph", {}).get("nodes", [])) > 0
        assert len(analysis.get("innovations", [])) > 0

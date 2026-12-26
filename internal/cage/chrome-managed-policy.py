#!/usr/bin/python3
"""Generate managed Google Chrome policies and sanitize profile language state."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import tempfile

CLAUDE_EXTENSION_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn"
CHROME_UPDATE_URL = "https://clients2.google.com/service/update2/crx"
POLICY_PATH = Path("/etc/opt/chrome/policies/managed/browser-policy.json")
BROWSER_ENV_PATH = Path("/etc/workbench/browser.env")
EXTENSION_FLAG_PATH = Path("/etc/workbench/chrome-claude-extension")
LANG_TAG_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")


def read_env_lang(env_path: Path = BROWSER_ENV_PATH) -> str:
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            key, sep, val = line.partition("=")
            if sep and key.strip() == "BROWSER_LANG":
                candidate = val.strip().strip("'\"")
                if LANG_TAG_RE.match(candidate):
                    return candidate
    except OSError:
        pass
    return "en-US"


def read_extension_flag(flag_path: Path = EXTENSION_FLAG_PATH) -> bool:
    try:
        return flag_path.read_text(encoding="utf-8").strip() == "1"
    except OSError:
        return False


def build_policy(lang: str, claude_extension: bool) -> dict:
    clean_lang = lang.strip() if LANG_TAG_RE.match(lang.strip()) else "en-US"
    policy: dict = {
        "ApplicationLocaleValue": clean_lang,
        "ForcedLanguages": [clean_lang],
        "SpellcheckLanguage": [clean_lang],
        "SyncTypesListDisabled": ["preferences"],
        "WebRtcIPHandlingPolicy": "disable_non_proxied_udp",
    }
    if claude_extension:
        policy["ExtensionInstallForcelist"] = [f"{CLAUDE_EXTENSION_ID};{CHROME_UPDATE_URL}"]
    return policy


def atomic_write_json(path: Path, data: dict, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def is_zh_tag(tag: str) -> bool:
    lower = tag.strip().lower()
    return lower == "zh" or lower.startswith("zh-") or lower.startswith("zh_")


def sanitize_profile_preferences(profile_dir: Path, lang: str) -> bool:
    clean_lang = lang.strip() if LANG_TAG_RE.match(lang.strip()) else "en-US"
    prefs_path = profile_dir / "Default" / "Preferences"
    if not prefs_path.is_file() or prefs_path.is_symlink():
        return False
    try:
        prefs = json.loads(prefs_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(prefs, dict):
        return False

    strip_zh = not is_zh_tag(clean_lang)
    intl = prefs.setdefault("intl", {})
    if isinstance(intl, dict):
        accept_raw = str(intl.get("accept_languages", ""))
        kept = [item.strip() for item in accept_raw.split(",") if item.strip()]
        if strip_zh:
            kept = [item for item in kept if not is_zh_tag(item)]
        if clean_lang not in kept:
            kept.insert(0, clean_lang)
        else:
            kept = [clean_lang] + [item for item in kept if item != clean_lang]
        intl["accept_languages"] = ",".join(kept)
        intl["selected_languages"] = ",".join(kept)

    spellcheck = prefs.setdefault("spellcheck", {})
    if isinstance(spellcheck, dict):
        spellcheck["dictionaries"] = [clean_lang]
        if strip_zh and isinstance(spellcheck.get("dictionary"), str) and is_zh_tag(spellcheck["dictionary"]):
            spellcheck["dictionary"] = clean_lang

    atomic_write_json(prefs_path, prefs, mode=0o600)
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Managed Chrome locale and extension policy helper")
    parser.add_argument("--apply", action="store_true", help="write managed policy JSON")
    parser.add_argument("--policy-path", default=str(POLICY_PATH))
    parser.add_argument("--lang", default="")
    parser.add_argument("--claude-extension", action="store_true")
    parser.add_argument("--sanitize-profile", default="", help="sanitize Default/Preferences under profile dir")
    args = parser.parse_args(argv)

    lang = args.lang.strip() or read_env_lang()
    if args.sanitize_profile:
        sanitize_profile_preferences(Path(args.sanitize_profile), lang)
        return 0
    enable_ext = args.claude_extension or read_extension_flag()
    policy = build_policy(lang, enable_ext)
    atomic_write_json(Path(args.policy_path), policy, mode=0o644)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
STATE_DIR = ROOT / ".codex" / "change-guards"
DEFAULT_INCLUDE = [
    "src/**",
    "public/**",
    "index.html",
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "tailwind.config.ts",
    "postcss.config.js",
]
IGNORE_PARTS = {".git", ".codex", "node_modules", "dist"}
IGNORE_SUFFIXES = {".DS_Store", ".tsbuildinfo"}


def normalize_pattern(pattern: str) -> str:
    return pattern.strip().lstrip("./")


def file_hash(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def is_ignored(path: Path) -> bool:
    if any(part in IGNORE_PARTS for part in path.parts):
        return True
    return any(str(path).endswith(suffix) for suffix in IGNORE_SUFFIXES)


def matches_any(path: str, patterns: list[str]) -> bool:
    normalized = path.replace("\\", "/")
    for pattern in patterns:
        candidate = normalize_pattern(pattern)
        if not candidate:
            continue
        if fnmatch.fnmatch(normalized, candidate):
            return True
        if normalized == candidate or normalized.startswith(candidate.rstrip("/") + "/"):
            return True
    return False


def collect_files(include: list[str]) -> dict[str, str]:
    snapshots: dict[str, str] = {}
    for path in ROOT.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT)
        if is_ignored(rel):
            continue
        rel_str = rel.as_posix()
        if matches_any(rel_str, include):
            snapshots[rel_str] = file_hash(path)
    return snapshots


def state_path(name: str) -> Path:
    return STATE_DIR / f"{name}.json"


def save_state(name: str, payload: dict) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    state_path(name).write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def load_state(name: str) -> dict:
    target = state_path(name)
    if not target.exists():
        raise SystemExit(f'Guard "{name}" does not exist.')
    return json.loads(target.read_text(encoding="utf-8"))


def command_start(args: argparse.Namespace) -> int:
    include = [normalize_pattern(item) for item in (args.include or DEFAULT_INCLUDE)]
    allow = [normalize_pattern(item) for item in (args.allow or [])]
    protect = [normalize_pattern(item) for item in (args.protect or [])]

    payload = {
        "name": args.name,
        "root": str(ROOT),
        "include": include,
        "allow": allow,
        "protect": protect,
        "snapshot": collect_files(include),
    }
    save_state(args.name, payload)
    print(f'Guard "{args.name}" created.')
    if allow:
      print("Allowed paths:")
      for item in allow:
          print(f"  - {item}")
    if protect:
      print("Protected paths:")
      for item in protect:
          print(f"  - {item}")
    return 0


def diff_snapshot(before: dict[str, str], after: dict[str, str]) -> list[str]:
    changed: set[str] = set()
    for path in set(before) | set(after):
        if before.get(path) != after.get(path):
            changed.add(path)
    return sorted(changed)


def command_status(args: argparse.Namespace) -> int:
    state = load_state(args.name)
    current = collect_files(state["include"])
    changed = diff_snapshot(state["snapshot"], current)
    if not changed:
        print("No changes detected.")
        return 0

    print("Changed files:")
    for path in changed:
        print(f"  - {path}")
    return 0


def command_verify(args: argparse.Namespace) -> int:
    state = load_state(args.name)
    current = collect_files(state["include"])
    changed = diff_snapshot(state["snapshot"], current)

    if not changed:
        print("Guard check passed. No changes detected.")
        return 0

    allow = state.get("allow", [])
    protect = state.get("protect", [])

    protected_hits = [path for path in changed if matches_any(path, protect)]
    disallowed = [path for path in changed if allow and not matches_any(path, allow)]

    print("Changed files:")
    for path in changed:
        print(f"  - {path}")

    if protected_hits:
        print("\nProtected files changed:")
        for path in protected_hits:
            print(f"  - {path}")

    if disallowed:
        print("\nOut-of-scope files changed:")
        for path in disallowed:
            print(f"  - {path}")

    if protected_hits or disallowed:
        return 1

    print("\nGuard check passed. Changes stayed within allowed scope.")
    return 0


def command_drop(args: argparse.Namespace) -> int:
    target = state_path(args.name)
    if target.exists():
        target.unlink()
        print(f'Guard "{args.name}" removed.')
        return 0
    print(f'Guard "{args.name}" does not exist.')
    return 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Scope guard for local Codex edits.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    start = subparsers.add_parser("start", help="Create a new guard snapshot.")
    start.add_argument("name")
    start.add_argument("--include", nargs="*", help="Files/globs to monitor.")
    start.add_argument("--allow", nargs="*", help="Files/globs allowed to change.")
    start.add_argument("--protect", nargs="*", help="Files/globs that must not change.")
    start.set_defaults(func=command_start)

    status = subparsers.add_parser("status", help="Show changed files since snapshot.")
    status.add_argument("name")
    status.set_defaults(func=command_status)

    verify = subparsers.add_parser("verify", help="Fail if protected or out-of-scope files changed.")
    verify.add_argument("name")
    verify.set_defaults(func=command_verify)

    drop = subparsers.add_parser("drop", help="Delete a guard snapshot.")
    drop.add_argument("name")
    drop.set_defaults(func=command_drop)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())

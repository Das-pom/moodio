# Change Guard

This repo now includes a local scope guard so feature work does not silently spill into unrelated files.

## What it does

- takes a baseline snapshot of important project files
- records which files are allowed to change for the current task
- records which files must stay untouched
- verifies the final diff stayed inside that boundary

## Commands

Create a guard:

```bash
python3 scripts/change_guard.py start ui-chat-fix \
  --allow src/App.tsx \
  --protect src/services/tts.ts src/config/voiceManifest.ts src/services/voiceOrchestrator.ts
```

See what changed since the snapshot:

```bash
python3 scripts/change_guard.py status ui-chat-fix
```

Verify scope before finishing:

```bash
python3 scripts/change_guard.py verify ui-chat-fix
```

Remove the snapshot after the task:

```bash
python3 scripts/change_guard.py drop ui-chat-fix
```

## Recommended workflow

1. Start every new task with a guard.
2. Put only the files you intend to touch into `--allow`.
3. Put already-fixed or sensitive files into `--protect`.
4. Run `verify` before considering the task done.

## Notes

- the guard is file-level, not line-level
- new files are treated as changes too
- ignored by default: `.codex/`, `node_modules/`, `dist/`, `.git/`

#!/usr/bin/env bash
# Copies the current Claude Code session transcript into prompts/ as a raw export.
# Wired as a Stop + SessionEnd hook (see .claude/settings.json). Reads the hook
# JSON payload on stdin, which carries transcript_path and session_id.
# Idempotent: re-runs overwrite the same per-session file, so prompts/ always
# holds the latest full transcript for each session with no manual export step.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest_dir="$repo_root/prompts"

payload="$(cat)"
transcript_path="$(printf '%s' "$payload" | jq -r '.transcript_path // empty')"
session_id="$(printf '%s' "$payload" | jq -r '.session_id // "unknown"')"

# Nothing to copy if the harness didn't hand us a real transcript path.
[ -n "$transcript_path" ] && [ -f "$transcript_path" ] || exit 0

mkdir -p "$dest_dir"
cp "$transcript_path" "$dest_dir/raw-session-$session_id.jsonl"

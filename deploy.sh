#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
has_restore=0
has_no_backup=0
for arg in "$@"; do
  case "$arg" in
    --restore) has_restore=1 ;;
    --no-backup) has_no_backup=1 ;;
  esac
done
if [ "$has_restore" -eq 0 ] && [ "$has_no_backup" -eq 0 ]; then
  exec node "$SCRIPT_DIR/scripts/deploy.mjs" --no-backup "$@"
fi
exec node "$SCRIPT_DIR/scripts/deploy.mjs" "$@"

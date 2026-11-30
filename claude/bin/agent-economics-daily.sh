#!/usr/bin/env bash
# Append yesterday-and-today's rows to the rolling CSV. Idempotent: the script
# skips dates already present, so running twice a day is harmless.
set -euo pipefail
exec python3 -I "$HOME/dotfiles/claude/bin/agent-economics.py" \
  --since "$(date -v-2d +%Y-%m-%d)" \
  --csv "$HOME/.claude/metrics/agent-economics.csv" \
  --quiet

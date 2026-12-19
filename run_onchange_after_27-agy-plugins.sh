#!/usr/bin/env bash
# Installs the Antigravity Marketplace plugins for Parallel search and Google
# Workspace. Auth is handled interactively through /plugin or /mcp; no secrets
# live in dotfiles. Idempotent.
set -euo pipefail
command -v agy >/dev/null 2>&1 || { echo "⏭  agy plugins: agy not on PATH" >&2; exit 0; }

installed="$(agy plugin list 2>/dev/null || true)"
plugins=(
  parallel@antigravity-plugins-partners
  gmail
  gcalendar
  gdrive
  gsheets
  gdocs
)

for spec in "${plugins[@]}"; do
  name="${spec%%@*}"
  if grep -Eq "^- ${name} \(" <<< "$installed"; then
    continue
  fi
  agy plugin install "$spec"
done

#!/usr/bin/env bash
# Installs two third-party design skill sets for every Claude Code project, at pinned
# versions: Impeccable (the look of a UI, and a detector for generic AI design) and three
# skills from Design with Intent (what a page is for, how it is organised, a usability
# review). Its other fifteen cover research, localisation and handoff, and would add to
# every session's skill list. Impeccable's hooks are left out because they would run on
# edits in every repo; `/impeccable hooks on` turns them on for one project.
# To update, change a version below. Idempotent.
set -euo pipefail

IMPECCABLE_VERSION=4.13.20
INTENT_COMMIT=1c892613256656df4afe90c220774562ebc7b8d8
INTENT_SKILLS=(strategize organize evaluate)
SKILLS_DIR="$HOME/.claude/skills"

command -v npx >/dev/null 2>&1 || { echo "⏭  design skills: npx not on PATH" >&2; exit 0; }

# No usage reporting, during the install or after it.
export DO_NOT_TRACK=1
npx -y "impeccable@${IMPECCABLE_VERSION}" install -y --user --providers=claude --no-hooks </dev/null
sh "$SKILLS_DIR/impeccable/scripts/impeccable" telemetry off

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 2 "https://codeload.github.com/ghaida/intent/tar.gz/${INTENT_COMMIT}" |
  tar -xz -C "$tmp" --strip-components 1
for skill in "${INTENT_SKILLS[@]}"; do
  [ -f "$tmp/skills/$skill/SKILL.md" ] || { echo "design skills: $skill is missing from Intent ${INTENT_COMMIT}" >&2; exit 1; }
done
for skill in "${INTENT_SKILLS[@]}"; do
  rm -rf "${SKILLS_DIR:?}/$skill"
  cp -R "$tmp/skills/$skill" "$SKILLS_DIR/$skill"
done

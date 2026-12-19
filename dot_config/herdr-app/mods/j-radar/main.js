// Radar: a 3-mode right-rail card.
//   Radar   follows focused().cwd — repo branch, dirty state, worktrees, open PRs,
//           recent commits, and repo memory; or active worktrees & recent repos
//           when sitting at ~/Code.
//   Today   Brisbane daylight ribbon + today's commits across ~/Code + agents
//           finished today.
//   Pulse   live 60-minute agent seismograph sampled every 30s (persisted locally).

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, focused, agents, spaces, readTextFile, home, theme, settings, checking, window, nextCommand } from "herdr";

const RADAR_EVERY = 45000;
const PR_CACHE_MS = 3 * 60000;
const TODAY_EVERY = 2 * 60000;
const PULSE_EVERY = 30000;
const MAX_SLOTS = 60;
const URGENCY = { idle: 1, done: 2, working: 3, blocked: 4, error: 4 };

const BRISBANE_LAT = -27.4698;
const BRISBANE_LON = 153.0251;

const TAB_KEY = "j-radar.tab";
const PULSE_KEY = "j-radar.pulse";
const DONE_KEY = "j-radar.done";

// Compute sunrise & sunset (minutes from local midnight) using NOAA solar geometry.
function daylight(date) {
  const start = new Date(date.getFullYear(), 0, 0);
  const doy = Math.floor((date - start) / 86400000);
  const tzHours = -date.getTimezoneOffset() / 60;
  const gamma = ((2 * Math.PI) / 365) * (doy - 1);
  const eqtime = 229.18 * (
    0.000075 +
    0.001868 * Math.cos(gamma) -
    0.032077 * Math.sin(gamma) -
    0.014615 * Math.cos(2 * gamma) -
    0.040849 * Math.sin(2 * gamma)
  );
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const latRad = (BRISBANE_LAT * Math.PI) / 180;
  const zenith = (90.833 * Math.PI) / 180;
  const cosHa = Math.max(-1, Math.min(1,
    Math.cos(zenith) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl)
  ));
  const haDeg = (Math.acos(cosHa) * 180) / Math.PI;
  const solarNoon = 720 - 4 * BRISBANE_LON - eqtime + tzHours * 60;
  const sunrise = Math.max(0, Math.min(1440, Math.round(solarNoon - haDeg * 4)));
  const sunset = Math.max(0, Math.min(1440, Math.round(solarNoon + haDeg * 4)));
  const nowMin = date.getHours() * 60 + date.getMinutes();
  return { sunrise, sunset, nowMin };
}

function hhmm(totalMin) {
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function shortTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function span(ms) {
  if (!(ms > 0)) return "now";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Parse concise bullet facts from a repo's .map/<repo>/memory.md
function parseMemory(text) {
  if (!text) return [];
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("- ")) continue;
    const full = line.slice(2).trim();
    if (!full) continue;
    const short = full.replace(/\s+source:.*$/i, "").replace(/\s*\(migrated from[^)]*\)\s*$/i, "").trim();
    out.push({ short, full });
    if (out.length >= 3) break;
  }
  return out;
}

const REPO_SCAN_SCRIPT = `
set -u
cwd="$1"
root="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$root" ]; then
  echo "MODE=overview"
  code_dir="$HOME/Code"
  echo "===WORKTREES==="
  if [ -d "$code_dir" ]; then
    for d in "$code_dir"/*; do
      [ -d "$d" ] || continue
      if [ -f "$d/.git" ]; then
        name="$(basename "$d")"
        br="$(git -C "$d" branch --show-current 2>/dev/null || git -C "$d" rev-parse --short HEAD 2>/dev/null || echo '?')"
        dirty="$(git -C "$d" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
        common="$(git -C "$d" rev-parse --git-common-dir 2>/dev/null || true)"
        parent=""
        if [ -n "$common" ]; then
          parent="$(basename "$(dirname "$common")")"
        fi
        printf "%s\\t%s\\t%s\\t%s\\t%s\\n" "$name" "$br" "$dirty" "$parent" "$d"
      fi
    done
  fi
  for wt_dir in "$HOME/Code/.worktrees" "$HOME/.herdr/worktrees"; do
    if [ -d "$wt_dir" ]; then
      for repo in "$wt_dir"/*; do
        [ -d "$repo" ] || continue
        parent="$(basename "$repo")"
        for d in "$repo"/*; do
          [ -d "$d" ] && [ -f "$d/.git" ] || continue
          name="$(basename "$d")"
          br="$(git -C "$d" branch --show-current 2>/dev/null || git -C "$d" rev-parse --short HEAD 2>/dev/null || echo '?')"
          dirty="$(git -C "$d" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
          printf "%s\\t%s\\t%s\\t%s\\t%s\\n" "$name" "$br" "$dirty" "$parent" "$d"
        done
      done
    fi
  done
  echo "===REPOS==="
  now="$(date +%s)"
  cutoff=$((now - 172800))
  if [ -d "$code_dir" ]; then
    for d in "$code_dir"/*; do
      [ -d "$d/.git" ] || continue
      name="$(basename "$d")"
      [ "$name" = ".map" ] && continue
      dirty="$(git -C "$d" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
      ts="$(git -C "$d" log -1 --format="%ct" 2>/dev/null || echo 0)"
      rel="$(git -C "$d" log -1 --format="%cr" 2>/dev/null || echo '')"
      if [ "$dirty" -gt 0 ] || [ "$ts" -ge "$cutoff" ]; then
        br="$(git -C "$d" branch --show-current 2>/dev/null || git -C "$d" rev-parse --short HEAD 2>/dev/null || echo '?')"
        sort_key="$ts"
        if [ "$dirty" -gt 0 ]; then
          sort_key=$((ts + 1000000000))
        fi
        printf "%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$sort_key" "$name" "$br" "$dirty" "$rel" "$d"
      fi
    done | sort -rn | head -n 8
  fi
  exit 0
fi

echo "MODE=repo"
echo "ROOT=$root"
echo "NAME=$(basename "$root")"
br="$(git -C "$root" branch --show-current 2>/dev/null || true)"
[ -n "$br" ] || br="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || echo 'detached')"
echo "BRANCH=$br"
status="$(git -C "$root" status --porcelain 2>/dev/null || true)"
staged=0; unstaged=0; untracked=0
if [ -n "$status" ]; then
  staged="$(printf '%s\n' "$status" | grep -cE '^[MADRC]' || true)"
  unstaged="$(printf '%s\n' "$status" | grep -cE '^.[MD]' || true)"
  untracked="$(printf '%s\n' "$status" | grep -c '^??' || true)"
fi
echo "DIRTY=$staged $unstaged $untracked"
ab="$(git -C "$root" rev-list --left-right --count '@{u}...HEAD' 2>/dev/null || echo '0 0')"
echo "AB=$ab"
rem="$(git -C "$root" remote get-url origin 2>/dev/null || true)"
echo "REMOTE=$rem"
echo "===WORKTREES==="
git -C "$root" worktree list --porcelain 2>/dev/null | awk '
  /^worktree /{w=substr($0,10)}
  /^branch /{b=substr($0,8); sub("^refs/heads/","",b)}
  /^detached/{b="detached"}
  /^$/{if(w!=""){print w "\\t" (b==""?"?":b); w=""; b=""}}
  END{if(w!=""){print w "\\t" (b==""?"?":b)}}
'
echo "===COMMITS==="
git -C "$root" log -n 4 --format="%h%x09%cr%x09%s" 2>/dev/null || true
`;

const TODAY_COMMITS_SCRIPT = `
set -u
code_dir="$HOME/Code"
[ -d "$code_dir" ] || exit 0
now="$(date +%s)"
cutoff=$((now - 129600))
{
  for d in "$code_dir"/*; do
    [ -d "$d" ] || continue
    name="$(basename "$d")"
    [ "$name" = ".map" ] && continue
    [ "$name" = ".worktrees" ] && continue
    if [ -d "$d/.git" ]; then
      logf="$d/.git/logs/HEAD"
      if [ -f "$logf" ]; then
        mt="$(stat -f %m "$logf" 2>/dev/null || echo 0)"
        [ "$mt" -ge "$cutoff" ] || continue
      fi
    elif [ ! -f "$d/.git" ]; then
      continue
    fi
    git -C "$d" log --since="midnight" --format="%ct%x09$name%x09%h%x09%s" -n 10 2>/dev/null || true
  done
  if [ -d "$code_dir/.worktrees" ]; then
    for repo in "$code_dir/.worktrees"/*; do
      [ -d "$repo" ] || continue
      rname="$(basename "$repo")"
      for d in "$repo"/*; do
        [ -d "$d" ] && [ -f "$d/.git" ] || continue
        git -C "$d" log --since="midnight" --format="%ct%x09$rname%x09%h%x09%s" -n 10 2>/dev/null || true
      done
    done
  fi
} | sort -rn | awk -F'\\t' '!seen[$3]++' | head -n 25
`;

function parseKv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0 && !line.startsWith("===")) {
      out[line.slice(0, eq)] = line.slice(eq + 1);
    }
  }
  return out;
}

function sectionLines(text, marker) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let inside = false;
  for (const line of lines) {
    if (line.startsWith("===")) {
      inside = line === `===${marker}===`;
      continue;
    }
    if (inside && line.trim()) out.push(line);
  }
  return out;
}

function prTone(p) {
  if (p.isDraft) return { tone: "idle", label: "draft" };
  const checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
  const failed = checks.some((c) => c.conclusion === "FAILURE" || c.conclusion === "ERROR" || c.state === "FAILURE" || c.state === "ERROR");
  const pending = checks.some((c) => c.status === "IN_PROGRESS" || c.status === "QUEUED" || c.state === "PENDING" || c.state === "EXPECTED");
  if (failed) return { tone: "blocked", label: "failing" };
  if (p.mergeable === "CONFLICTING") return { tone: "blocked", label: "conflict" };
  if (pending) return { tone: "working", label: "running" };
  return { tone: "done", label: "ready" };
}

function compactRel(rel) {
  return String(rel || "")
    .replace(" seconds ago", "s")
    .replace(" second ago", "s")
    .replace(" minutes ago", "m")
    .replace(" minute ago", "m")
    .replace(" hours ago", "h")
    .replace(" hour ago", "h")
    .replace(" days ago", "d")
    .replace(" day ago", "d")
    .replace(" weeks ago", "w")
    .replace(" week ago", "w")
    .replace(" ago", "");
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore storage errors */ }
}

const FIXTURE_RADAR = {
  mode: "repo",
  root: "~/Code/toolkit",
  name: "toolkit",
  branch: "feat/rail-cards",
  staged: 1,
  unstaged: 2,
  untracked: 0,
  behind: 0,
  ahead: 2,
  worktrees: [
    { path: "~/Code/toolkit", branch: "feat/rail-cards" },
    { path: "~/.herdr/worktrees/toolkit/fix-tests", branch: "fix/tests" },
  ],
  commits: [
    { hash: "a1b2c3d", age: "18m", subject: "Refine compact status meters" },
    { hash: "e4f5g6h", age: "2h", subject: "Add daylight ribbon helper" },
  ],
  prs: [
    { number: 42, title: "feat: quieter rail cards", url: "https://github.com/", isDraft: false, mergeable: "MERGEABLE", statusCheckRollup: [{ state: "PENDING" }] },
  ],
  memory: [
    { short: "Keep layout tweaks focused on keyboard flow.", full: "Keep layout tweaks focused on keyboard flow." },
  ],
};

const FIXTURE_TODAY = [
  { ts: Math.floor(Date.now() / 1000) - 900, repo: "toolkit", hash: "a1b2c3d", subject: "Refine compact status meters" },
  { ts: Math.floor(Date.now() / 1000) - 4200, repo: "api", hash: "9f8e7d6", subject: "Handle expired token errors cleanly" },
  { ts: Math.floor(Date.now() / 1000) - 10800, repo: "docs", hash: "1122334", subject: "Document rail keyboard shortcuts" },
];

function fixturePulse() {
  const nowMin = Math.floor(Date.now() / 60000);
  const mk = (pattern) => {
    const slots = {};
    for (let i = 0; i < MAX_SLOTS; i++) {
      slots[nowMin - i] = pattern(i);
    }
    return slots;
  };
  return {
    t1: { address: "t1", space: "api", app: "Claude Code", status: "blocked", lastSeen: Date.now(), slots: mk((i) => i < 4 ? "blocked" : i < 18 ? "working" : "idle") },
    t2: { address: "t2", space: "frontend", app: "Antigravity", status: "working", lastSeen: Date.now(), slots: mk((i) => i < 12 ? "working" : i < 24 ? "idle" : "working") },
    t3: { address: "t3", space: "docs", app: "Codex", status: "done", lastSeen: Date.now(), slots: mk((i) => i < 6 ? "done" : i < 20 ? "working" : "idle") },
  };
}

export default class Radar extends View {
  init(_props, cx) {
    this.tab = localStorage.getItem(TAB_KEY) || "radar";
    if (!["radar", "today", "pulse"].includes(this.tab)) this.tab = "radar";

    this.radar = null;
    this.radarAt = 0;
    this.radarBusy = false;
    this.radarError = null;
    this.lastCwd = null;
    this.prCache = {};
    this.showAllWorktrees = false;

    this.todayCommits = [];
    this.todayAt = 0;
    this.todayBusy = false;
    this.todayError = null;

    this.pulse = {};
    this.finishedToday = [];
    this.seenDone = new Set();

    if (checking()) {
      this.radar = FIXTURE_RADAR;
      this.radarAt = Date.now();
      this.todayCommits = FIXTURE_TODAY;
      this.todayAt = Date.now();
      this.pulse = fixturePulse();
      this.finishedToday = [{ address: "t3", space: "docs", title: "README updates complete", at: Date.now() - 600000 }];
      return;
    }

    // Restore persisted pulse + finished-today lists (prune stale data).
    this.pulse = this.prunePulse(loadJson(PULSE_KEY, {}), Math.floor(Date.now() / 60000));
    const savedDone = loadJson(DONE_KEY, null);
    if (savedDone && savedDone.day === todayKey() && Array.isArray(savedDone.items)) {
      this.finishedToday = savedDone.items.slice(0, 12);
      for (const item of this.finishedToday) this.seenDone.add(`${item.address}:${item.seq ?? item.at}`);
    }

    // Initial samples
    this.recordPulse();
    const cwd = focused()?.cwd;
    if (cwd) {
      this.lastCwd = cwd;
      this.refreshRadar(cx, cwd);
    }
    if (this.tab === "today") {
      this.refreshToday(cx);
    }

    // Listen for palette commands (j-radar.radar / .today / .pulse)
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "radar" || cmd === "today" || cmd === "pulse") {
          this.setTab(cmd, cx);
        }
      }
    });

    // Single gentle 30s ticker handles Pulse sampling and conditional refreshes.
    cx.timer.every(PULSE_EVERY, (cx) => {
      if (window()?.visible === false) return;
      this.recordPulse();
      const now = Date.now();
      if (this.tab === "radar" && now - this.radarAt >= RADAR_EVERY) {
        const cur = focused()?.cwd;
        if (cur) this.refreshRadar(cx, cur);
      } else if (this.tab === "today" && now - this.todayAt >= TODAY_EVERY) {
        this.refreshToday(cx);
      } else {
        cx.notify();
      }
    });
  }

  setTab(tab, cx) {
    this.tab = tab;
    try { localStorage.setItem(TAB_KEY, tab); } catch { /* ignore */ }
    if (tab === "radar" && (!this.radarAt || Date.now() - this.radarAt > RADAR_EVERY)) {
      const cur = focused()?.cwd;
      if (cur) this.refreshRadar(cx, cur);
    }
    if (tab === "today" && (!this.todayAt || Date.now() - this.todayAt > TODAY_EVERY)) {
      this.refreshToday(cx);
    }
    cx.notify();
  }

  prunePulse(map, nowMin) {
    const minKeep = nowMin - MAX_SLOTS + 1;
    const out = {};
    for (const [addr, entry] of Object.entries(map || {})) {
      if (!entry || !entry.slots) continue;
      const slots = {};
      let hasAny = false;
      for (const [k, v] of Object.entries(entry.slots)) {
        const m = Number(k);
        if (m >= minKeep && m <= nowMin) {
          slots[m] = v;
          hasAny = true;
        }
      }
      if (hasAny) out[addr] = { ...entry, slots };
    }
    return out;
  }

  recordPulse() {
    const now = Date.now();
    const nowMin = Math.floor(now / 60000);
    const live = agents();
    let doneChanged = false;
    const day = todayKey();

    for (const a of live) {
      const prev = this.pulse[a.address] ?? { address: a.address, slots: {} };
      const curSt = prev.slots[nowMin];
      const nextSt = (!curSt || (URGENCY[a.status] ?? 0) >= (URGENCY[curSt] ?? 0)) ? a.status : curSt;
      this.pulse[a.address] = {
        address: a.address,
        space: a.space_name || a.address,
        app: a.program?.name || a.app || "agent",
        status: a.status,
        lastSeen: now,
        slots: { ...prev.slots, [nowMin]: nextSt },
      };

      if (a.status === "done") {
        const k = `${a.address}:${a.seq ?? ""}`;
        if (!this.seenDone.has(k)) {
          this.seenDone.add(k);
          this.finishedToday = [
            { address: a.address, seq: a.seq, space: a.space_name || a.address, title: a.title || a.program?.name || "finished", at: now },
            ...this.finishedToday.filter((x) => !(x.address === a.address && x.seq === a.seq)),
          ].slice(0, 12);
          doneChanged = true;
        }
      }
    }

    this.pulse = this.prunePulse(this.pulse, nowMin);
    saveJson(PULSE_KEY, this.pulse);
    if (doneChanged) {
      saveJson(DONE_KEY, { day, items: this.finishedToday });
    }
  }

  refreshRadar(cx, cwd) {
    if (!cwd || this.radarBusy) return;
    this.radarBusy = true;
    this.lastCwd = cwd;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", REPO_SCAN_SCRIPT, "_", cwd], { timeout: 10000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n")[0] || `exit ${r.code}`);
        const raw = r.stdout;
        const kv = parseKv(raw);

        if (kv.MODE === "repo") {
          const [staged, unstaged, untracked] = (kv.DIRTY || "0 0 0").split(/\s+/).map((n) => Number(n) || 0);
          const [behind, ahead] = (kv.AB || "0 0").split(/\s+/).map((n) => Number(n) || 0);
          const worktrees = sectionLines(raw, "WORKTREES").map((l) => {
            const [path, branch] = l.split("\t");
            return { path, branch };
          });
          const commits = sectionLines(raw, "COMMITS").map((l) => {
            const [hash, age, ...rest] = l.split("\t");
            return { hash, age: compactRel(age), subject: rest.join(" ") };
          });
          const name = kv.NAME || "";
          const root = kv.ROOT || cwd;
          const isGithub = /github\.com/i.test(kv.REMOTE || "");

          // Memory file in ~/Code/.map/<repo>/memory.md
          let memory = [];
          try {
            const memText = await readTextFile(`${home()}/Code/.map/${name}/memory.md`);
            memory = parseMemory(memText);
          } catch { /* absent */ }

          // Cached PR lookup per repo (read-only gh pr list)
          let prs = this.prCache[root]?.prs ?? [];
          const cachedAt = this.prCache[root]?.at ?? 0;
          if (isGithub && Date.now() - cachedAt > PR_CACHE_MS) {
            try {
              const prRes = await exec(
                "gh",
                ["pr", "list", "--json", "number,title,url,isDraft,mergeable,updatedAt,statusCheckRollup", "--limit", "5"],
                { cwd: root, timeout: 15000 }
              );
              if (prRes.code === 0) {
                prs = JSON.parse(prRes.stdout);
                this.prCache[root] = { at: Date.now(), prs };
              }
            } catch { /* keep cached prs */ }
          }

          this.radar = { mode: "repo", root, name, branch: kv.BRANCH || "?", staged, unstaged, untracked, behind, ahead, worktrees, commits, prs, memory };
        } else {
          const worktrees = sectionLines(raw, "WORKTREES").map((l) => {
            const [name, branch, dirty, parent, path] = l.split("\t");
            return { name, branch, dirty: Number(dirty) || 0, parent, path };
          });
          const repos = sectionLines(raw, "REPOS").map((l) => {
            const [_sort, name, branch, dirty, rel, path] = l.split("\t");
            return { name, branch, dirty: Number(dirty) || 0, age: compactRel(rel), path };
          });
          this.radar = { mode: "overview", worktrees, repos };
        }
        this.radarError = null;
      } catch (e) {
        this.radarError = String(e?.message ?? e).split("\n")[0];
      }
      this.radarAt = Date.now();
      this.radarBusy = false;
      cx.notify();
    });
  }

  refreshToday(cx) {
    if (this.todayBusy) return;
    this.todayBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", TODAY_COMMITS_SCRIPT], { timeout: 15000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n")[0] || `exit ${r.code}`);
        this.todayCommits = r.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => {
            const [ts, repo, hash, ...rest] = l.split("\t");
            return { ts: Number(ts) || 0, repo, hash, subject: rest.join(" ") };
          });
        this.todayError = null;
      } catch (e) {
        this.todayError = String(e?.message ?? e).split("\n")[0];
      }
      this.todayAt = Date.now();
      this.todayBusy = false;
      cx.notify();
    });
  }

  openFolder(folder) {
    const match = spaces().find((s) => s.folder === folder);
    if (match) run("space.select", { id: match.id });
    else run("tab.new", { folder });
  }

  sectionTitle(label, extra, t, mono) {
    return h_flex().flex_none().items_center().gap(6).pt(4)
      .child(div().text_size(10.5).text_color(t.dim).child(label))
      .when(extra !== null && extra !== undefined, (el) =>
        el.child(div().font_family(mono).text_size(10.5).text_color(t.dim).child(String(extra)))
      );
  }

  renderRadar(t, mono) {
    const r = this.radar;
    if (!r) {
      return div().px(4).py(8).text_size(12).text_color(t.dim)
        .child(this.radarError ? this.radarError : (this.radarBusy ? "Scanning workspace…" : "Waiting for focused terminal…"));
    }

    if (r.mode === "repo") {
      const totalDirty = r.staged + r.unstaged + r.untracked;
      const dirtyLabel = totalDirty ? `${totalDirty} changed` : "clean";
      const abParts = [];
      if (r.ahead) abParts.push(`↑${r.ahead}`);
      if (r.behind) abParts.push(`↓${r.behind}`);

      return v_flex().gap(6)
        // Repo hero card
        .child(v_flex().p(10).gap(4).rounded(8).bg(t.chrome)
          .child(h_flex().items_center().gap(6)
            .child(div().flex_1().min_w(0).truncate().font_medium().text_size(12.5).text_color(t.foreground).child(r.name))
            .child(div().flex_none().font_family(mono).text_size(10.5)
              .text_color(totalDirty ? t.working : t.done).child(dirtyLabel)))
          .child(h_flex().items_center().gap(6)
            .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(11).text_color(t.ansi6 ?? t.accent).child(r.branch))
            .when(abParts.length > 0, (el) =>
              el.child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.muted).child(abParts.join(" ")))
            ))
          .when(totalDirty > 0, (el) =>
            el.child(div().font_family(mono).text_size(10).text_color(t.dim)
              .child(`${r.staged} staged · ${r.unstaged} mod · ${r.untracked} new`))
          ))
        // Worktrees (only if > 1)
        .when(r.worktrees.length > 1, (el) => el.child(v_flex().gap(2)
          .child(this.sectionTitle("Worktrees", r.worktrees.length, t, mono))
          .children(r.worktrees.map((w, i) => {
            const name = w.path.split("/").pop() || w.path;
            return h_flex().id(`wt-${i}`).h(22).px(6).gap(6).items_center().rounded(5).cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip(w.path)
              .on_click(() => this.openFolder(w.path))
              .child(div().w(6).h(6).rounded(3).bg(w.path === r.root ? t.accent : t.dim))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(name))
              .child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.muted).child(w.branch));
          }))))
        // Open PRs for this repo
        .when(r.prs.length > 0, (el) => el.child(v_flex().gap(2)
          .child(this.sectionTitle("Open PRs", r.prs.length, t, mono))
          .children(r.prs.map((p) => {
            const st = prTone(p);
            return h_flex().id(`rpr-${p.number}`).h(24).px(6).gap(6).items_center().rounded(5).cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip(`#${p.number}: ${p.title}`)
              .on_click(() => { exec("open", [p.url]).catch(() => {}); })
              .child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.dim).child(`#${p.number}`))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(p.title))
              .child(div().flex_none().text_size(10.5).text_color(t[st.tone]).child(st.label));
          }))))
        // Recent commits
        .when(r.commits.length > 0, (el) => el.child(v_flex().gap(2)
          .child(this.sectionTitle("Recent commits", null, t, mono))
          .children(r.commits.map((c) =>
            h_flex().id(`rc-${c.hash}`).h(22).px(4).gap(6).items_center()
              .tooltip(`${c.hash} · ${c.age} ago\n${c.subject}`)
              .child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.dim).child(c.hash.slice(0, 7)))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(c.subject))
              .child(div().flex_none().font_family(mono).text_size(10).text_color(t.dim).child(c.age))
          ))))
        // Memory notes
        .when(r.memory.length > 0, (el) => el.child(v_flex().gap(3)
          .child(this.sectionTitle("Memory", r.memory.length, t, mono))
          .children(r.memory.map((m, i) =>
            div().id(`rm-${i}`).px(6).py(3).rounded(5).bg(t.chrome).text_size(11).text_color(t.muted).truncate()
              .tooltip(m.full)
              .child(m.short)
          ))));
    }

    // Overview mode (e.g. sitting in ~/Code root)
    const sortedWts = r.worktrees
      .slice()
      .sort((a, b) => (b.dirty - a.dirty) || a.name.localeCompare(b.name));
    const wtLimit = this.showAllWorktrees ? sortedWts.length : 5;
    const shownWts = sortedWts.slice(0, wtLimit);
    const hiddenWts = sortedWts.length - shownWts.length;

    return v_flex().gap(6)
      .when(sortedWts.length > 0, (el) => el.child(v_flex().gap(2)
        .child(h_flex().flex_none().items_center().gap(6).pt(4)
          .child(div().text_size(10.5).text_color(t.dim).child("Active worktrees"))
          .child(div().font_family(mono).text_size(10.5).text_color(t.dim).child(String(sortedWts.length)))
          .child(div().flex_1())
          .when(sortedWts.length > 5, (el) =>
            el.child(div().id("owt-toggle").text_size(10).text_color(t.dim).cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => { this.showAllWorktrees = !this.showAllWorktrees; cx.notify(); })
              .child(this.showAllWorktrees ? "less" : `+${hiddenWts} more`))
          ))
        .children(shownWts.map((w, i) =>
          h_flex().id(`owt-${i}`).h(22).px(6).gap(6).items_center().rounded(5).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .tooltip(`${w.parent ? `${w.parent} → ` : ""}${w.path}`)
            .on_click(() => this.openFolder(w.path))
            .child(div().size(6).rounded(3).bg(w.dirty ? t.working : t.ansi6 ?? t.accent))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(w.name))
            .child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.muted).child(w.branch))
            .when(w.dirty > 0, (el) =>
              el.child(div().flex_none().font_family(mono).text_size(10).text_color(t.working).child(`${w.dirty}*`))
            )
        ))))
      .child(v_flex().gap(2)
        .child(this.sectionTitle("Active repos", r.repos.length, t, mono))
        .when(!r.repos.length, (el) => el.child(div().px(6).py(4).text_size(11.5).text_color(t.dim).child("No dirty or recent repos.")))
        .children(r.repos.map((rp) =>
          h_flex().id(`orp-${rp.name}`).h(24).px(6).gap(6).items_center().rounded(5).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .tooltip(`${rp.path} (${rp.branch})`)
            .on_click(() => this.openFolder(rp.path))
            .child(div().size(6).rounded(3).bg(rp.dirty ? t.working : t.done))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(rp.name))
            .when(rp.dirty > 0, (el) =>
              el.child(div().flex_none().font_family(mono).text_size(10).text_color(t.working).child(`${rp.dirty}*`))
            )
            .child(div().w(28).flex_none().text_right().font_family(mono).text_size(10).text_color(t.dim).child(rp.age))
        )));
  }

  renderToday(t, mono, now) {
    const sun = daylight(new Date(now));
    const leftPct = Math.round((sun.sunrise / 1440) * 100);
    const widthPct = Math.max(4, Math.round(((sun.sunset - sun.sunrise) / 1440) * 100));
    const nowPct = Math.max(1, Math.min(99, Math.round((sun.nowMin / 1440) * 100)));
    const repoCount = new Set(this.todayCommits.map((c) => c.repo)).size;

    return v_flex().gap(8)
      // Brisbane daylight ribbon
      .child(v_flex().p(10).gap(6).rounded(8).bg(t.chrome)
        .child(h_flex().items_baseline().gap(6)
          .child(div().font_family(mono).text_size(12.5).font_medium().text_color(t.foreground).child(hhmm(sun.nowMin)))
          .child(div().flex_1().text_size(10.5).text_color(t.dim).child("Brisbane"))
          .child(div().font_family(mono).text_size(10.5).text_color(t.working).child(`☀ ${hhmm(sun.sunrise)}–${hhmm(sun.sunset)}`)))
        .child(div().relative().w_full().h(5).rounded(3).bg(t.raised)
          .child(div().absolute().top(0).h(5).rounded(3).bg(t.working).left(`${leftPct}%`).w(`${widthPct}%`))
          .child(div().absolute().top(-2).w(3).h(9).rounded(1).bg(t.foreground).left(`${nowPct}%`))))
      // Today's commits
      .child(v_flex().gap(2)
        .child(this.sectionTitle("Shipped today", `${this.todayCommits.length} · ${repoCount} ${repoCount === 1 ? "repo" : "repos"}`, t, mono))
        .when(Boolean(this.todayError), (el) => el.child(div().px(4).text_size(11).text_color(t.blocked).truncate().child(this.todayError)))
        .when(!this.todayCommits.length && !this.todayError, (el) =>
          el.child(div().px(4).py(4).text_size(11.5).text_color(t.dim).child(this.todayBusy ? "Scanning commits…" : "No commits yet today."))
        )
        .children(this.todayCommits.map((c) =>
          h_flex().id(`tc-${c.repo}-${c.hash}`).h(22).px(4).gap(6).items_center()
            .tooltip(`${c.repo} ${c.hash}\n${c.subject}`)
            .child(div().w(66).flex_none().truncate().text_size(11).text_color(t.muted).child(c.repo))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(c.subject))
            .child(div().flex_none().font_family(mono).text_size(10).text_color(t.dim).child(shortTime(c.ts * 1000)))
        )))
      // Agents finished today
      .when(this.finishedToday.length > 0, (el) => el.child(v_flex().gap(2)
        .child(this.sectionTitle("Finished agents", this.finishedToday.length, t, mono))
        .children(this.finishedToday.map((f, i) =>
          h_flex().id(`fd-${i}`).h(22).px(4).gap(6).items_center().rounded(5).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .tooltip(`${f.space}: ${f.title}`)
            .on_click(() => run("agent.focus", { terminal: f.address }))
            .child(div().size(6).rounded(3).bg(t.done))
            .child(div().w(64).flex_none().truncate().text_size(11).text_color(t.muted).child(f.space))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(f.title))
            .child(div().flex_none().font_family(mono).text_size(10).text_color(t.dim).child(shortTime(f.at)))
        ))));
  }

  renderPulse(t, mono, now) {
    const nowMin = Math.floor(now / 60000);
    const liveMap = new Map((checking() ? [] : agents()).map((a) => [a.address, a]));
    const lanes = Object.values(this.pulse)
      .sort((a, b) => {
        const ua = liveMap.has(a.address) ? (URGENCY[a.status] ?? 0) + 10 : (URGENCY[a.status] ?? 0);
        const ub = liveMap.has(b.address) ? (URGENCY[b.status] ?? 0) + 10 : (URGENCY[b.status] ?? 0);
        if (ub !== ua) return ub - ua;
        return (b.lastSeen ?? 0) - (a.lastSeen ?? 0);
      })
      .slice(0, 12);

    const cellColor = (st) => {
      if (st === "blocked" || st === "error") return t.blocked;
      if (st === "working") return t.working;
      if (st === "done") return t.done;
      if (st === "idle") return t.raised;
      return t.chrome;
    };

    const slots = Array.from({ length: MAX_SLOTS }, (_, i) => nowMin - (MAX_SLOTS - 1 - i));

    return v_flex().gap(5)
      .when(!lanes.length, (el) => el.child(div().px(4).py(6).text_size(11.5).text_color(t.dim).child("No agent history yet.")))
      .children(lanes.map((lane) => {
        const live = liveMap.has(lane.address) || checking();
        const stColor = lane.status === "blocked" || lane.status === "error" ? t.blocked
          : lane.status === "working" ? t.working
          : lane.status === "done" ? t.done : t.dim;
        return v_flex().id(`pl-${lane.address}`).gap(2).px(4).py(2).rounded(6)
          .when(live, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click(() => run("agent.focus", { terminal: lane.address })))
          .tooltip(`${lane.space} · ${lane.app} (${lane.status})`)
          .child(h_flex().items_baseline().gap(6)
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(live ? t.foreground : t.muted).child(lane.space))
            .child(div().flex_none().text_size(10).text_color(t.dim).child(lane.app))
            .child(div().flex_none().font_family(mono).text_size(10).text_color(stColor).child(lane.status)))
          .child(h_flex().w_full().h(8).gap(1).items_center()
            .children(slots.map((m) =>
              div().flex_1().h(7).rounded(1).bg(cellColor(lane.slots[m]))
            )));
      }))
      .when(lanes.length > 0, (el) => el.child(h_flex().px(4).pt(2).justify_between()
        .child(div().font_family(mono).text_size(9.5).text_color(t.dim).child("-60m"))
        .child(div().font_family(mono).text_size(9.5).text_color(t.dim).child("-30m"))
        .child(div().font_family(mono).text_size(9.5).text_color(t.dim).child("now"))));
  }

  render(cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const now = Date.now();

    // Follow focused terminal's cwd automatically when on Radar tab.
    if (!checking()) {
      const cwd = focused()?.cwd;
      if (this.tab === "radar" && cwd && cwd !== this.lastCwd && !this.radarBusy) {
        this.refreshRadar(cx, cwd);
      }
    }

    const tabs = [
      { id: "radar", label: "Radar" },
      { id: "today", label: "Today" },
      { id: "pulse", label: "Pulse" },
    ];

    const busy = this.tab === "radar" ? this.radarBusy : this.tab === "today" ? this.todayBusy : false;
    const at = this.tab === "radar" ? this.radarAt : this.tab === "today" ? this.todayAt : now;
    const age = this.tab === "pulse" ? "live" : (at ? (now - at < 60000 ? "now" : span(now - at)) : "");

    return v_flex().id("root").size_full().min_h(0).overflow_hidden().text_size(12)
      .child(h_flex().id("jr-head").flex_none().h(36).px(10).gap(4).items_center()
        .children(tabs.map((tb) => {
          const active = this.tab === tb.id;
          return div().id(`jr-tab-${tb.id}`).px(8).py(3).rounded(6).text_size(11).cursor_pointer()
            .when(active, (el) => el.bg(t.raised).text_color(t.foreground).font_medium())
            .when(!active, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover)))
            .on_click((_e, cx) => this.setTab(tb.id, cx))
            .child(tb.label);
        }))
        .child(div().flex_1())
        .child(div().id("jr-refresh").px(5).py(2).rounded(4).text_size(10.5).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip("Refresh")
          .on_click((_e, cx) => {
            if (this.tab === "radar") {
              const cur = focused()?.cwd;
              if (cur) this.refreshRadar(cx, cur);
            } else if (this.tab === "today") {
              this.refreshToday(cx);
            } else {
              this.recordPulse();
              cx.notify();
            }
          })
          .child(busy ? "…" : age)))
      .child(v_flex().id("jr-body").flex_1().min_h(0).overflow_y_scroll().px(10).pb(10)
        .child(this.tab === "radar"
          ? this.renderRadar(t, mono)
          : this.tab === "today"
            ? this.renderToday(t, mono, now)
            : this.renderPulse(t, mono, now)));
  }
}

// Allowance: how much of each active AI subscription window is used, where
// the pace says it will land, and when it resets. Reads claude-usage,
// `agy usage --json`, codex-usage, and grok-usage. Untouched buckets and
// dormant providers (not running locally and not seen active within 7 days)
// drop off automatically, and wake back up as soon as they are used again.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, agents, theme, settings, props, closeOverlay, checking, window } from "herdr";

const EVERY = 10 * 60000;          // refresh active sources at most every 10 min while visible
const WEEK = 7 * 24 * 60;          // minutes; Claude and Grok report weekly windows without a duration
const ACTIVE_TTL_MS = 7 * 86400000; // keep a failing provider visible for 7d after its last active read
const DORMANT_RECHECK_MS = 6 * 3600000; // re-probe dormant providers every 6h (or on click / live agent)

const ACTIVE_KEY = "j-quota.active";
const DORMANT_KEY = "j-quota.dormant";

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

// Turn raw CLI output (often multi-line with an embedded JSON error body) into
// a short display label plus the full detail string for the tooltip.
function parseError(stderr, stdout, code, cmd) {
  const raw = String(stderr || stdout || "").trim();
  const detail = raw || `exit ${code}`;
  const lower = raw.toLowerCase();

  let extracted = null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      extracted =
        parsed?.detail?.code ||
        parsed?.error?.code ||
        parsed?.detail?.message ||
        parsed?.error?.message ||
        null;
    } catch { /* fall through to text heuristics */ }
  }

  const probe = `${extracted ?? ""} ${lower}`.toLowerCase();
  if (probe.includes("token_expired") || probe.includes("token has expired")) {
    return { error: "token expired", errorDetail: detail };
  }
  if (probe.includes("401") || probe.includes("unauthorized") || probe.includes("login")) {
    return { error: "sign in needed", errorDetail: detail };
  }
  if (probe.includes("rate_limit") || probe.includes("429")) {
    return { error: "rate limited", errorDetail: detail };
  }
  if (probe.includes("not found") || probe.includes("command not found") || probe.includes("enoent")) {
    return { error: "not installed", errorDetail: detail };
  }

  if (extracted && typeof extracted === "string") {
    const clean = extracted.replace(/_/g, " ").trim();
    return { error: clean.length > 36 ? `${clean.slice(0, 35)}…` : clean, errorDetail: detail };
  }

  const prefix = cmd ? new RegExp(`^${cmd.split(" ")[0]}:\\s*`, "i") : null;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[\s{}\[\],"]+$/.test(l));
  const first = lines.length ? (prefix ? lines[0].replace(prefix, "") : lines[0]) : `exit ${code}`;
  const short = first.length > 36 ? `${first.slice(0, 35)}…` : first;
  return { error: short || `exit ${code}`, errorDetail: detail };
}

function parseStandard(id, name, json) {
  return (json.windows ?? []).map((w) => ({
    key: `${id}-${w.window}-${w.model ?? ""}`,
    provider: id,
    name: w.model ? `${name} ${w.model}` : name,
    used: Math.max(0, Math.min(100, Number(w.usedPercent) || 0)),
    resets: w.resetsAt ? Date.parse(w.resetsAt) : NaN,
    minutes: Number(w.durationMinutes) || WEEK,
    stale: json.source === "snapshot" ? (json.snapshotAgeMinutes ?? "?") : null,
    extra: id === "codex" && json.limitResetsAvailable ? `${json.limitResetsAvailable} resets in hand` : null,
  }));
}

function parseAgy(_id, _name, json) {
  const groups = json?.command?.data?.groups ?? [];
  const out = [];
  for (const g of groups) {
    const groupLabel =
      g.name === "Gemini Models" ? "Gemini"
        : g.name === "Claude and GPT models" ? "Agy 3P"
          : (g.name || "Gemini");
    for (const b of g.buckets ?? []) {
      const rem = Number(b.remaining_fraction);
      const used = Number.isFinite(rem)
        ? Math.max(0, Math.min(100, Math.round((1 - rem) * 100)))
        : 0;
      const resets = b.reset_time ? Date.parse(b.reset_time) : NaN;
      // Dynamically drop untouched model buckets (e.g. 3P models at 100% with no reset time).
      if (used === 0 && !Number.isFinite(resets)) continue;
      const winLabel = b.window === "5h" ? "5h" : b.window === "weekly" ? "7d" : (b.window || b.name || "");
      const minutes = b.window === "5h" ? 5 * 60 : WEEK;
      out.push({
        key: `agy-${b.id || `${groupLabel}-${winLabel}`}`,
        provider: "agy",
        name: winLabel ? `${groupLabel} ${winLabel}` : groupLabel,
        used,
        resets,
        minutes,
        stale: null,
        extra: null,
      });
    }
  }
  return out;
}

const SOURCES = [
  { id: "claude", name: "Claude", cmd: "claude-usage --json", agentMatch: /claude/i, parse: parseStandard },
  { id: "agy", name: "Gemini", cmd: "agy usage --json", agentMatch: /antigravity|agy|gemini/i, parse: parseAgy },
  { id: "codex", name: "Codex", cmd: "codex-usage --json", agentMatch: /codex|openai/i, parse: parseStandard },
  { id: "grok", name: "Grok", cmd: "grok-usage --json", agentMatch: /grok/i, parse: parseStandard },
];

async function read(src) {
  try {
    // stdin closed, as the skill runs them; ~/.local/bin first in case the app's PATH lacks it.
    const r = await exec("sh", ["-c", `PATH="$HOME/.local/bin:$PATH"; ${src.cmd} </dev/null`], { timeout: 25000 });
    if (r.code !== 0) {
      const err = parseError(r.stderr, r.stdout, r.code, src.cmd);
      return { ok: false, src, ...err };
    }
    const out = src.parse(src.id, src.name, JSON.parse(r.stdout));
    return { ok: true, src, rows: out };
  } catch (e) {
    const err = parseError(String(e?.message ?? e), "", 1, src.cmd);
    return { ok: false, src, ...err };
  }
}

function span(ms) {
  if (!(ms > 0)) return "now";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function formatResetLocal(ms) {
  if (!Number.isFinite(ms)) return "unknown";
  return new Date(ms).toLocaleString("en-AU", { weekday: "short", hour: "numeric", minute: "2-digit" });
}

// Pace and urgency rules, aware of short (e.g. 5h) vs weekly/multi-day windows.
function judge(r, now) {
  if (!Number.isFinite(r.resets)) {
    return { tone: null, note: null, projected: r.used, elapsed: 0 };
  }
  const left = r.resets - now;
  const totalMs = r.minutes * 60000;
  const elapsed = Math.max(0.02, Math.min(1, 1 - left / totalMs));
  const projected = Math.round(r.used / elapsed);

  if (r.minutes < 24 * 60) {
    if (r.used >= 80 && left > totalMs * 0.25) return { tone: "blocked", note: "hot", projected, elapsed };
    if (projected > 115 && elapsed >= 0.2 && r.used >= 35) return { tone: "working", note: `pace ${Math.min(projected, 999)}%`, projected, elapsed };
    return { tone: null, note: null, projected, elapsed };
  }

  if (r.used > 80 && left > 86400000) return { tone: "blocked", note: "short", projected, elapsed };
  if (r.used < 50 && left < 86400000) return { tone: "done", note: "use it", projected, elapsed };
  if (projected > 100 && left > 86400000) return { tone: "working", note: `pace ${Math.min(projected, 999)}%`, projected, elapsed };
  return { tone: null, note: null, projected, elapsed };
}

const SAMPLE_CODEX_401 = `codex-usage: failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized; body={\n  "error": {\n    "message": "Your authentication token has expired.",\n    "code": "token_expired"\n  }\n}`;

const FIXTURE_ROWS = [
  { key: "claude-weekly_all-", provider: "claude", name: "Claude", used: 55, resets: Date.now() + 7 * 3600000, minutes: WEEK, stale: null },
  { key: "claude-weekly_scoped-Fable", provider: "claude", name: "Claude Fable", used: 76, resets: Date.now() + 7 * 3600000, minutes: WEEK, stale: null },
  { key: "agy-gemini-5h", provider: "agy", name: "Gemini 5h", used: 5, resets: Date.now() + 4.5 * 3600000, minutes: 300, stale: null },
  { key: "agy-gemini-weekly", provider: "agy", name: "Gemini 7d", used: 1, resets: Date.now() + 6.9 * 86400000, minutes: WEEK, stale: null },
  { key: "grok-weekly-", provider: "grok", name: "Grok", used: 17, resets: Date.now() + 12 * 3600000, minutes: WEEK, stale: null },
];

const FIXTURE_DORMANT = [
  { id: "codex", name: "Codex", ...parseError(SAMPLE_CODEX_401, "", 1, "codex-usage") },
];

export default class Quota extends View {
  init(_props, cx) {
    this.rows = [];
    this.dormant = [];
    this.showDormant = false;
    this.at = 0;
    this.busy = false;
    this.width = 300;

    if (checking()) {
      this.rows = FIXTURE_ROWS;
      this.dormant = FIXTURE_DORMANT;
      this.at = Date.now();
      return;
    }

    this.lastActive = loadJson(ACTIVE_KEY, {});
    this.dormantCache = loadJson(DORMANT_KEY, {});
    this.refresh(cx);

    // Minute ticks keep "resets in" honest and wake dormant providers immediately if an agent starts.
    cx.timer.every(60000, (cx) => {
      if (window()?.visible === false) return;
      const live = this.liveProviders();
      const woke = this.dormant.some((d) => live.has(d.id));
      if (woke || Date.now() - this.at > EVERY) this.refresh(cx, { force: woke });
      else cx.notify();
    });
  }

  liveProviders() {
    const out = new Set();
    if (checking()) return out;
    for (const a of agents()) {
      const probe = `${a.app ?? ""} ${a.program?.key ?? ""} ${a.program?.name ?? ""}`;
      for (const src of SOURCES) {
        if (src.agentMatch.test(probe)) out.add(src.id);
      }
    }
    return out;
  }

  refresh(cx, { force = false } = {}) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const now = Date.now();
      const live = this.liveProviders();

      const tasks = SOURCES.map((src) => {
        const lastOk = Number(this.lastActive[src.id]) || 0;
        const recentlyActive = lastOk > 0 && now - lastOk < ACTIVE_TTL_MS;
        const cached = this.dormantCache[src.id];
        const skipAsDormant =
          !force &&
          !live.has(src.id) &&
          !recentlyActive &&
          cached &&
          now - (Number(cached.checkedAt) || 0) < DORMANT_RECHECK_MS;

        if (skipAsDormant) {
          return Promise.resolve({ ok: false, skipped: true, src, error: cached.reason, errorDetail: cached.detail });
        }
        return read(src);
      });

      const results = await Promise.all(tasks);
      const nextRows = [];
      const nextDormant = [];

      for (const res of results) {
        const { src } = res;
        const lastOk = Number(this.lastActive[src.id]) || 0;
        const recentlyActive = lastOk > 0 && now - lastOk < ACTIVE_TTL_MS;

        if (res.skipped) {
          nextDormant.push({ id: src.id, name: src.name, error: res.error, errorDetail: res.errorDetail });
          continue;
        }

        if (res.ok) {
          const activeWin = res.rows.filter((w) => w.used > 0 || Number.isFinite(w.resets));
          if (activeWin.length > 0) {
            this.lastActive[src.id] = now;
            delete this.dormantCache[src.id];
            nextRows.push(...activeWin);
          } else if (live.has(src.id) || recentlyActive) {
            // Provider is active/recent, just no non-zero/scheduled windows right now.
            delete this.dormantCache[src.id];
          } else {
            this.dormantCache[src.id] = { checkedAt: now, reason: "unused", detail: `${src.name}: no active usage windows.` };
            nextDormant.push({ id: src.id, name: src.name, error: "unused", errorDetail: `${src.name}: no active usage windows.` });
          }
          continue;
        }

        // Probe failed: show loudly if a live agent matches or it was active within 7 days;
        // otherwise dynamically drop it off into dormant.
        if (live.has(src.id) || recentlyActive) {
          nextRows.push({ key: src.id, provider: src.id, name: src.name, error: res.error, errorDetail: res.errorDetail });
        } else {
          this.dormantCache[src.id] = { checkedAt: now, reason: res.error, detail: res.errorDetail };
          nextDormant.push({ id: src.id, name: src.name, error: res.error, errorDetail: res.errorDetail });
        }
      }

      saveJson(ACTIVE_KEY, this.lastActive);
      saveJson(DORMANT_KEY, this.dormantCache);

      this.rows = nextRows;
      this.dormant = nextDormant;
      this.at = Date.now();
      this.busy = false;
      cx.notify();
    });
  }

  meter(r, t, now, mono, wide, compact) {
    if (r.error) {
      const tip = r.errorDetail || r.error;
      if (compact) {
        return h_flex().id(`q-${r.key}`).items_center().gap(8).h(22).flex_none()
          .tooltip(`${r.name}: ${tip}`)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.name))
          .child(div().flex_none().text_size(11).text_color(t.blocked).child(r.error));
      }
      return v_flex().id(`q-${r.key}`).gap(3).py(5)
        .child(h_flex().items_center().gap(8)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.name))
          .child(div().text_size(11).text_color(t.blocked).child(r.error)))
        .child(div().text_size(11).text_color(t.dim).truncate().tooltip(tip).child(tip.replace(/\s+/g, " ")));
    }
    const j = judge(r, now);
    const fill = j.tone ? t[j.tone] : t.foreground;
    const resetIn = Number.isFinite(r.resets) ? span(r.resets - now) : "—";
    const resetLocal = formatResetLocal(r.resets);
    const tipParts = [
      `${r.name}: ${r.used}% used`,
      Number.isFinite(r.resets) ? `resets ${resetLocal} (in ${resetIn})` : null,
      j.note ? `(${j.note})` : null,
      Number.isFinite(r.resets) ? `at this pace: ${j.projected}%` : null,
      r.stale !== null && r.stale !== undefined ? `snapshot ${r.stale}m old` : null,
      r.extra,
    ].filter(Boolean);

    if (compact) {
      const tag = j.note || (r.stale !== null && r.stale !== undefined ? `snap ${r.stale}m` : null);
      const tagColor = j.note ? t[j.tone] : t.dim;
      return v_flex().id(`q-${r.key}`).flex_none().gap(3)
        .tooltip(tipParts.join(" · "))
        .child(h_flex().items_baseline().gap(6)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.name))
          .when(Boolean(tag), (el) => el.child(div().flex_none().text_size(10.5).text_color(tagColor).child(tag)))
          .child(div().flex_none().font_family(mono).text_size(11.5).text_color(j.tone ? t[j.tone] : t.foreground).child(`${r.used}%`))
          .child(div().w(28).flex_none().text_right().font_family(mono).text_size(11).text_color(t.dim).child(resetIn)))
        .child(div().relative().w_full().h(4).rounded(2).bg(t.raised)
          .child(div().absolute().top(0).left(0).h(4).rounded(2).bg(fill).w(`${r.used}%`))
          .when(Number.isFinite(r.resets), (el) => el.child(div().absolute().top(-2).h(8).w(1.5).bg(t.muted).left(`${Math.round(j.elapsed * 100)}%`))));
    }

    const sub = [
      wide && Number.isFinite(r.resets) ? `resets ${resetLocal} (in ${resetIn})` : resetIn,
      j.note,
      r.stale !== null && r.stale !== undefined ? `snapshot ${r.stale}m old` : null,
      wide ? r.extra : null,
    ].filter(Boolean).join("  ·  ");
    return v_flex().id(`q-${r.key}`).flex_none().gap(5).py(5)
      .tooltip(tipParts.join(" · "))
      .child(h_flex().items_baseline().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.name))
        .child(div().font_family(mono).text_size(12).text_color(j.tone ? t[j.tone] : t.foreground).child(`${r.used}%`)))
      .child(div().relative().w_full().h(4).rounded(2).bg(t.raised)
        .child(div().absolute().top(0).left(0).h(4).rounded(2).bg(fill).w(`${r.used}%`))
        .when(Number.isFinite(r.resets), (el) => el.child(div().absolute().top(-2).h(8).w(1.5).bg(t.muted).left(`${Math.round(j.elapsed * 100)}%`))))
      .child(div().text_size(11).text_color(j.tone ? t[j.tone] : t.dim).truncate().child(sub));
  }

  dormantRow(d, t) {
    return h_flex().id(`qd-${d.id}`).items_center().gap(8).h(20).flex_none()
      .tooltip(`${d.name}: ${d.errorDetail || d.error}`)
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(d.name))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(d.error));
  }

  render(_cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const now = Date.now();
    const overlay = props()?.overlay;
    const wide = this.width >= 220;
    const age = this.at ? (now - this.at < 60000 ? "just now" : `${span(now - this.at)} ago`) : "";
    const dormantTip = this.dormant.length
      ? `Auto-hidden: ${this.dormant.map((d) => `${d.name} (${d.error})`).join(", ")}. Click to ${this.showDormant ? "hide" : "show"}.`
      : "";

    return v_flex().id("root").size_full().min_h(0).overflow_hidden().px(14).py(10).gap(6).text_size(12.5)
      .when(Boolean(overlay), (el) => el.bg(t.popover).px(18).py(14))
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); } })
      .child(h_flex().id("q-head").flex_none().items_center().gap(6).pb(2).cursor_pointer()
        .tooltip("Refresh allowances (re-checks dormant providers)")
        .on_click((_e, cx) => this.refresh(cx, { force: true }))
        .child(div().text_size(11).text_color(t.dim).child("Allowance"))
        .when(this.dormant.length > 0 && !overlay, (el) =>
          el.child(div().id("q-dormant-toggle").text_size(10.5).text_color(t.dim).cursor_pointer()
            .hover((s) => s.text_color(t.foreground))
            .tooltip(dormantTip)
            .on_click((_e, cx) => { cx.stop_propagation(); this.showDormant = !this.showDormant; cx.notify(); })
            .child(`· ${this.dormant.length} off`))
        )
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.busy ? "reading…" : age))
        .when(Boolean(overlay), (el) => el.child(div().id("q-close").text_size(11).text_color(t.muted).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); closeOverlay(overlay); }).child("Close"))))
      .child(v_flex().id("q-list").flex_1().min_h(0).overflow_y_scroll().gap(7).pb(2)
        .when(!this.rows.length && !this.dormant.length, (el) => el.child(div().py(6).text_color(t.dim).child(this.busy ? "Reading allowances…" : "Nothing read yet")))
        .children(this.rows.map((r) => this.meter(r, t, now, mono, wide, !overlay)))
        .when(this.dormant.length > 0 && (this.showDormant || Boolean(overlay)), (el) =>
          el.child(v_flex().id("q-dormant-list").pt(4).gap(2).border_t(1).border_color(t.border)
            .child(div().text_size(10).text_color(t.dim).child("Dormant"))
            .children(this.dormant.map((d) => this.dormantRow(d, t))))
        ));
  }
}

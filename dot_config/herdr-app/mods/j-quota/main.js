// Allowance: how much of each subscription window is used, where the pace says
// it will land, and when it resets. Reads the quota skill's three scripts
// (claude-usage, codex-usage, grok-usage); none starts a model request, but
// each reaches its provider's network endpoint, so it polls gently.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, settings, props, closeOverlay, checking, window } from "herdr";

const EVERY = 10 * 60000; // refresh at most this often while the window is on screen
const WEEK = 7 * 24 * 60;  // minutes; Claude and Grok report weekly windows without a duration

const SOURCES = [
  { id: "claude", name: "Claude", cmd: "claude-usage" },
  { id: "codex", name: "Codex", cmd: "codex-usage" },
  { id: "grok", name: "Grok", cmd: "grok-usage" },
];

// One meter per window. A provider that fails yields one row with its message.
function rows(id, name, json) {
  return (json.windows ?? []).map((w) => ({
    key: `${id}-${w.window}-${w.model ?? ""}`,
    name: w.model ? `${name} ${w.model}` : name,
    used: Math.max(0, Math.min(100, Number(w.usedPercent) || 0)),
    resets: Date.parse(w.resetsAt),
    minutes: Number(w.durationMinutes) || WEEK,
    stale: json.source === "snapshot" ? (json.snapshotAgeMinutes ?? "?") : null,
    extra: id === "codex" && json.limitResetsAvailable ? `${json.limitResetsAvailable} resets in hand` : null,
  }));
}

async function read(src) {
  try {
    // stdin closed, as the skill runs them; ~/.local/bin first in case the app's PATH lacks it.
    const r = await exec("sh", ["-c", `PATH="$HOME/.local/bin:$PATH"; ${src.cmd} --json </dev/null`], { timeout: 20000 });
    if (r.code !== 0) return [{ key: src.id, name: src.name, error: (r.stderr || r.stdout).trim().split("\n").pop() || `exit ${r.code}` }];
    const out = rows(src.id, src.name, JSON.parse(r.stdout));
    return out.length ? out : [{ key: src.id, name: src.name, error: "no window reported" }];
  } catch (e) {
    return [{ key: src.id, name: src.name, error: String(e?.message ?? e).split("\n")[0] }];
  }
}

function span(ms) {
  if (!(ms > 0)) return "now";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

// The quota skill's two rules, plus where the current pace lands at reset.
function judge(r, now) {
  const left = r.resets - now;
  const elapsed = Math.max(0.02, Math.min(1, 1 - left / (r.minutes * 60000)));
  const projected = Math.round(r.used / elapsed);
  if (r.used > 80 && left > 86400000) return { tone: "blocked", note: "short", projected, elapsed };
  if (r.used < 50 && left < 86400000) return { tone: "done", note: "use it", projected, elapsed };
  if (projected > 100 && left > 86400000) return { tone: "working", note: `on pace for ${Math.min(projected, 999)}%`, projected, elapsed };
  return { tone: null, note: null, projected, elapsed };
}

const FIXTURE = [
  { key: "claude-weekly_all-", name: "Claude", used: 64, resets: Date.now() + 3 * 86400000, minutes: WEEK, stale: null },
  { key: "claude-weekly_scoped-Fable", name: "Claude Fable", used: 85, resets: Date.now() + 2 * 86400000, minutes: WEEK, stale: 12 },
  { key: "codex-primary-", name: "Codex", used: 20, resets: Date.now() + 5 * 3600000, minutes: WEEK, extra: "2 resets in hand" },
  { key: "grok", name: "Grok", error: "login expired" },
];

export default class Quota extends View {
  init(_props, cx) {
    this.rows = [];
    this.at = 0;
    this.busy = false;
    this.width = 300;
    if (checking()) { this.rows = FIXTURE; this.at = Date.now(); return; }
    this.refresh(cx);
    // Minute ticks keep "resets in" honest; data refreshes only while the window is seen.
    cx.timer.every(60000, (cx) => {
      if (window()?.visible === false) return;
      if (Date.now() - this.at > EVERY) this.refresh(cx);
      else cx.notify();
    });
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const all = await Promise.all(SOURCES.map(read));
      this.rows = all.flat();
      this.at = Date.now();
      this.busy = false;
      cx.notify();
    });
  }

  meter(r, t, now, mono, wide, compact) {
    if (r.error) {
      return v_flex().gap(3).py(5)
        .child(h_flex().items_center().gap(8)
          .child(div().flex_1().text_color(t.foreground).child(r.name))
          .child(div().text_size(11).text_color(t.blocked).child("unavailable")))
        .child(div().text_size(11).text_color(t.dim).truncate().tooltip(r.error).child(r.error));
    }
    const j = judge(r, now);
    const fill = j.tone ? t[j.tone] : t.foreground;
    if (compact) {
      // Sidebar: one line per window, name, track, % and time to reset; the note lives in the tooltip.
      return h_flex().id(`q-${r.key}`).items_center().gap(8).h(22)
        .tooltip(`${r.name}: ${r.used}% used, resets in ${span(r.resets - now)}${j.note ? ` (${j.note})` : ""}. At this pace: ${j.projected}%.`)
        .child(div().w(84).truncate().text_color(t.foreground).child(r.name))
        .child(div().relative().flex_1().h(3).rounded(2).bg(t.raised)
          .child(div().absolute().top(0).left(0).h(3).rounded(2).bg(fill).w(`${r.used}%`))
          .child(div().absolute().top(-2).h(7).w(1).bg(t.muted).left(`${Math.round(j.elapsed * 100)}%`)))
        .child(div().w(34).text_right().font_family(mono).text_size(11.5).text_color(j.tone ? t[j.tone] : t.foreground).child(`${r.used}%`))
        .child(div().w(28).text_right().text_size(11).text_color(t.dim).child(span(r.resets - now)));
    }
    const sub = [wide ? `resets in ${span(r.resets - now)}` : span(r.resets - now), j.note, r.stale !== null && r.stale !== undefined ? `snapshot ${r.stale}m old` : null, wide ? r.extra : null]
      .filter(Boolean).join("  ·  ");
    return v_flex().id(`q-${r.key}`).gap(5).py(5)
      .tooltip(`${r.name}: ${r.used}% used, resets ${new Date(r.resets).toLocaleString()}. At this pace: ${j.projected}%.`)
      .child(h_flex().items_baseline().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.name))
        .child(div().font_family(mono).text_size(12).text_color(j.tone ? t[j.tone] : t.foreground).child(`${r.used}%`)))
      // The track: the fill is what's used, the hairline is how far through the window we are.
      .child(div().relative().w_full().h(3).rounded(2).bg(t.raised)
        .child(div().absolute().top(0).left(0).h(3).rounded(2).bg(fill).w(`${r.used}%`))
        .child(div().absolute().top(-2).h(7).w(1).bg(t.muted).left(`${Math.round(j.elapsed * 100)}%`)))
      .child(div().text_size(11).text_color(j.tone ? t[j.tone] : t.dim).truncate().child(sub));
  }

  render(cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const now = Date.now();
    const overlay = props()?.overlay;
    const wide = this.width >= 220;
    const age = this.at ? (now - this.at < 60000 ? "just now" : `${span(now - this.at)} ago`) : "";
    return v_flex().id("root").size_full().min_h(0).overflow_hidden().px(14).py(10).gap(4).text_size(12.5)
      .when(Boolean(overlay), (el) => el.bg(t.popover).px(18).py(14))
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); } })
      .child(h_flex().id("q-head").items_center().gap(8).pb(4).cursor_pointer()
        .tooltip("Refresh")
        .on_click((_e, cx) => this.refresh(cx))
        .child(div().flex_1().text_size(11).text_color(t.dim).child("Allowance"))
        .child(div().text_size(11).text_color(t.dim).child(this.busy ? "reading…" : age))
        .when(Boolean(overlay), (el) => el.child(div().id("q-close").text_size(11).text_color(t.muted).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); closeOverlay(overlay); }).child("Close"))))
      .when(!this.rows.length, (el) => el.child(div().py(6).text_color(t.dim).child(this.busy ? "Reading allowances…" : "Nothing read yet")))
      .children(this.rows.map((r) => this.meter(r, t, now, mono, wide, !overlay)));
  }
}

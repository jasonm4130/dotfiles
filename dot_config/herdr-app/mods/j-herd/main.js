// The Herd: a quiet pixel-art paddock where each live agent is a tiny creature
// tinted by provider. Uses native GPUI animations only (zero JS redraw timers).
// Click any creature to jump straight to its terminal.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, theme, settings, run, checking } from "herdr";

const ORDER = { blocked: 0, error: 0, working: 1, done: 2, idle: 3 };

const FIXTURE = [
  { address: "t1", space_name: "api", app: "claude-code", program: { name: "Claude Code" }, status: "blocked", title: "Confirm migration", focused: false },
  { address: "t2", space_name: "frontend", app: "antigravity", program: { name: "Antigravity" }, status: "working", title: "Refactor layout", focused: true },
  { address: "t3", space_name: "docs", app: "codex", program: { name: "Codex" }, status: "working", title: "Update README", focused: false },
  { address: "t4", space_name: "infra", app: "claude-code", program: { name: "Claude Code" }, status: "done", title: "Plan ready", focused: false },
  { address: "t5", space_name: "notes", app: "grok", program: { name: "Grok" }, status: "idle", title: "Waiting", focused: false },
];

function providerColor(agent, t) {
  const id = `${agent.app ?? ""} ${agent.program?.key ?? ""} ${agent.program?.name ?? ""}`.toLowerCase();
  if (id.includes("claude")) return t.ansi4 ?? t.working;
  if (id.includes("antigravity") || id.includes("agy") || id.includes("gemini")) return t.ansi3 ?? t.accent;
  if (id.includes("codex") || id.includes("openai")) return t.ansi6 ?? t.accent;
  if (id.includes("grok")) return t.ansi5 ?? t.muted;
  return t.ansi2 ?? t.done;
}

// 6×5 pixel-grid critter (unit = 3px → 18×15px).
function critter(color, t, sleeping) {
  if (sleeping) {
    return div().relative().w(18).h(15)
      // Curled wool body resting on the grass
      .child(div().absolute().left(2).top(5).w(14).h(3).rounded(1).bg(color))
      .child(div().absolute().left(0).top(8).w(18).h(6).rounded(1).bg(color))
      // Tucked head
      .child(div().absolute().left(12).top(8).w(6).h(6).rounded(1).bg(t.background))
      // Closed eye line
      .child(div().absolute().left(14).top(11).w(3).h(1).bg(t.muted));
  }
  return div().relative().w(18).h(15)
    // Fluffy wool crown & body
    .child(div().absolute().left(3).top(0).w(12).h(3).rounded(1).bg(color))
    .child(div().absolute().left(0).top(3).w(18).h(6).rounded(1).bg(color))
    // Tiny tail puff
    .child(div().absolute().left(0).top(1).w(3).h(3).rounded(1).bg(color))
    // Face patch + bright eye
    .child(div().absolute().left(12).top(3).w(6).h(6).rounded(1).bg(t.background))
    .child(div().absolute().left(15).top(5).w(2).h(2).bg(t.foreground))
    // Legs
    .child(div().absolute().left(3).top(9).w(3).h(5).bg(t.muted))
    .child(div().absolute().left(12).top(9).w(3).h(5).bg(t.muted));
}

function statusBadge(status, t, mono) {
  if (status === "blocked" || status === "error") {
    return div().h(12).font_family(mono).text_size(11).font_bold().text_color(t.blocked)
      .loop("opacity", { from: 0.65, to: 1, period: 650 })
      .child("!");
  }
  if (status === "working") {
    return div().h(12).font_family(mono).text_size(9.5).text_color(t.working)
      .frames(["·", "•", "✦", "•"], 280)
      .child("·");
  }
  if (status === "done") {
    return div().h(12).text_size(8.5).text_color(t.done)
      .loop("opacity", { from: 0.4, to: 1, period: 1600 })
      .child("●");
  }
  return div().h(12).font_family(mono).text_size(8.5).text_color(t.dim)
    .frames(["z", "Z", " "], 1200)
    .child("z");
}

function placeRow(items, pastureW, y) {
  if (!items.length) return [];
  const margin = 12;
  const spriteW = 18;
  const usable = Math.max(spriteW, pastureW - margin * 2 - spriteW);
  return items.map((a, i) => {
    const x = items.length === 1
      ? Math.round((pastureW - spriteW) / 2)
      : Math.round(margin + (usable * i) / (items.length - 1));
    return { a, x, y };
  });
}

export default class Herd extends View {
  init(_props, _cx) {
    this.width = 312;
    this.height = 124;
  }

  counts(list, t, mono) {
    const n = { blocked: 0, working: 0, done: 0, idle: 0 };
    for (const a of list) {
      if (a.status === "blocked" || a.status === "error") n.blocked++;
      else if (a.status === "working") n.working++;
      else if (a.status === "done") n.done++;
      else n.idle++;
    }
    const parts = [];
    if (n.blocked) parts.push(div().font_family(mono).text_size(10.5).text_color(t.blocked).child(`${n.blocked}!`));
    if (n.working) parts.push(div().font_family(mono).text_size(10.5).text_color(t.working).child(`${n.working} run`));
    if (n.done) parts.push(div().font_family(mono).text_size(10.5).text_color(t.done).child(`${n.done} done`));
    if (n.idle) parts.push(div().font_family(mono).text_size(10.5).text_color(t.dim).child(`${n.idle} idle`));
    return parts;
  }

  render(_cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const list = (checking() ? FIXTURE : agents())
      .slice()
      .sort((a, b) => (ORDER[a.status] ?? 4) - (ORDER[b.status] ?? 4));

    const pastureW = Math.max(120, this.width - 24);
    const pastureH = Math.max(64, this.height - 40);
    // Keep front row (badge 12 + sprite 15 + focus 3 = 30px) well clear of the bottom
    // and back row (badge 12 + sprite 15 = 27px) clear of front row's bounce (-5px).
    const frontY = Math.max(36, pastureH - 38);
    const backY = Math.max(1, Math.min(4, frontY - 33));

    let placed;
    if (list.length > 6) {
      const active = list.filter((a) => a.status !== "idle");
      const idle = list.filter((a) => a.status === "idle");
      const front = active.length ? active : list.slice(0, Math.ceil(list.length / 2));
      const back = active.length ? idle : list.slice(Math.ceil(list.length / 2));
      placed = [...placeRow(back, pastureW, backY), ...placeRow(front, pastureW, frontY)];
    } else {
      placed = placeRow(list, pastureW, frontY);
    }

    const summary = this.counts(list, t, mono);
    const tufts = [0.12, 0.29, 0.48, 0.67, 0.86];

    return v_flex().id("root").size_full().min_h(0).overflow_hidden().px(12).py(9).gap(6)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) > 3 || Math.abs(size.height - this.height) > 3) {
          this.width = size.width;
          this.height = size.height;
          cx.notify();
        }
      })
      .child(h_flex().flex_none().items_center().gap(6)
        .child(div().flex_1().text_size(11).text_color(t.dim).child("The Herd"))
        .children(summary.flatMap((el, i) => i ? [div().text_size(10).text_color(t.border).child("·"), el] : [el])))
      .child(div().id("pasture").relative().flex_1().w_full().min_h(48).rounded(8).bg(t.chrome).overflow_hidden()
        // Quiet meadow horizon line + pixel tufts
        .child(div().absolute().left(0).right(0).bottom(10).h(1).bg(t.border))
        .children(tufts.map((f, i) =>
          div().id(`tuft-${i}`).absolute().bottom(11).left(Math.round(pastureW * f)).w(2).h(i % 2 === 0 ? 3 : 2).bg(t.raised)
        ))
        .when(!list.length, (el) => el.child(
          h_flex().size_full().items_center().justify_center()
            .child(div().text_size(11).text_color(t.dim).child("Pasture quiet"))
        ))
        .children(placed.map(({ a, x, y }, idx) => {
          const isBlocked = a.status === "blocked" || a.status === "error";
          const isWorking = a.status === "working";
          const isIdle = a.status === "idle";
          const color = providerColor(a, t);
          const who = a.program?.name || a.app || "agent";
          const tip = `${a.space_name} · ${who} (${a.status})${a.title ? `\n${a.title}` : ""}`;
          return v_flex().id(`h-${a.address}`).absolute().left(x).top(y).items_center().cursor_pointer()
            .tooltip(tip)
            .when(isIdle, (el) => el.opacity(0.68))
            .when(isBlocked, (el) => el.loop("top", { from: y, to: Math.max(2, y - 5), period: 520 }))
            .when(isWorking, (el) => el.loop("left", {
              from: Math.max(6, x - 5),
              to: Math.min(pastureW - 24, x + 5),
              period: 2400 + (idx % 3) * 450,
            }))
            .on_click(() => run("agent.focus", { terminal: a.address }))
            .child(statusBadge(a.status, t, mono))
            .child(critter(color, t, isIdle))
            .when(a.focused, (el) => el.child(div().mt(1).w(14).h(2).rounded(1).bg(t.accent)));
        })));
  }
}

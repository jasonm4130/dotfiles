// System: CPU, memory, network and disk sparklines for the sidebar.
// One cheap shell sample (ps, vm_stat, netstat, iostat, df; ~40 ms) every
// few seconds, only while the window is on screen. macOS only.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, settings, checking, window } from "herdr";

const EVERY = 2000; // ms between samples
const POINTS = 60;  // two minutes of history

// cpu% (ps, averaged over cores), mem% (active + wired + compressed),
// total en* bytes in/out, cumulative disk0 MB, data-volume used%.
const SAMPLE = `
ncpu=$(sysctl -n hw.ncpu); mem=$(sysctl -n hw.memsize)
ps -A -o %cpu= | awk -v n="$ncpu" '{s+=$1} END{printf "%.1f ", s/n}'
vm_stat | awk -v m="$mem" '/page size of/{p=$8} /Pages active/{a=$3} /Pages wired/{w=$4} /occupied by compressor/{c=$5} END{printf "%.1f ", (a+w+c)*p/m*100}'
netstat -ibn | awk '$1 ~ /^en[0-9]/ && $3 ~ /^<Link/ {i+=$(NF-4); o+=$(NF-1)} END{printf "%d %d ", i, o}'
iostat -Id disk0 | awk 'NR==3{printf "%s ", $3}'
df -k /System/Volumes/Data | awk 'NR==2{gsub("%","",$5); print $5}'
`;

function rate(bytesPerSec) {
  const kb = bytesPerSec / 1024;
  if (kb < 1000) return `${kb.toFixed(0)}K`;
  const mb = kb / 1024;
  return mb < 100 ? `${mb.toFixed(1)}M` : `${mb.toFixed(0)}M`;
}

function fixture() {
  const wave = (k, base, amp) => Array.from({ length: POINTS }, (_, i) => base + amp * Math.sin(i / k) ** 2);
  return {
    cpu: wave(6, 10, 40), mem: wave(30, 55, 5), net: wave(4, 0, 3e6), disk: wave(9, 0, 2e7),
    now: { cpu: 32, mem: 58, down: 1.2e6, up: 2e5, disk: 4e6, used: 51 },
  };
}

export default class Stats extends View {
  init(_props, cx) {
    this.cpu = []; this.mem = []; this.net = []; this.disk = [];
    this.now = null;
    this.prev = null;
    this.busy = false;
    if (checking()) { Object.assign(this, fixture()); return; }
    this.sample(cx);
    cx.timer.every(EVERY, (cx) => {
      if (window()?.visible === false) { this.prev = null; return; }
      this.sample(cx);
    });
  }

  sample(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", SAMPLE], { timeout: 5000 });
        const [cpu, mem, rx, tx, mb, used] = r.stdout.trim().split(/\s+/).map(Number);
        const at = Date.now();
        if ([cpu, mem, rx, tx, mb, used].every(Number.isFinite)) {
          const p = this.prev;
          if (p) {
            const s = (at - p.at) / 1000;
            const down = Math.max(0, (rx - p.rx) / s), up = Math.max(0, (tx - p.tx) / s);
            const disk = Math.max(0, ((mb - p.mb) * 1048576) / s);
            this.push("net", down + up);
            this.push("disk", disk);
            this.now = { cpu, mem, down, up, disk, used };
          } else {
            this.now = { ...(this.now ?? { down: 0, up: 0, disk: 0 }), cpu, mem, used };
          }
          this.push("cpu", Math.min(100, cpu));
          this.push("mem", mem);
          this.prev = { at, rx, tx, mb };
        }
      } catch { /* keep the last picture */ }
      this.busy = false;
      cx.notify();
    });
  }

  push(key, v) {
    const a = this[key];
    a.push(v);
    if (a.length > POINTS) a.shift();
  }

  // Bars grow from the bottom, newest on the right; a fixed scale (percent)
  // or the window's own peak (rates).
  spark(id, values, max, color) {
    const top = max ?? Math.max(1, ...values);
    return h_flex().id(id).w_full().h(16).items_end().justify_end().gap(1).overflow_hidden()
      .children(values.map((v, i) => div().id(`${id}-${i}`).w(2).flex_none().rounded(1).bg(color)
        .h(Math.max(1, Math.round((Math.min(v, top) / top) * 16)))));
  }

  row(key, name, values, max, color, value, tip, t, mono) {
    return v_flex().id(`s-${key}`).gap(2).pb(4).tooltip(tip)
      .child(h_flex().items_baseline().gap(8)
        .child(div().flex_1().text_color(t.foreground).child(name))
        .child(div().font_family(mono).text_size(11).text_color(t.muted).child(value)))
      .child(this.spark(`sp-${key}`, values, max, color));
  }

  render(_cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const n = this.now;
    const pct = (v) => (n ? `${Math.round(v)}%` : "…");
    const ansi = (i, fallback) => t[`ansi${i}`] ?? fallback;
    return v_flex().id("root").size_full().min_h(0).overflow_hidden().px(14).py(10).gap(2).text_size(12)
      .child(div().pb(4).text_size(11).text_color(t.dim).child("System"))
      .child(this.row("cpu", "CPU", this.cpu, 100, ansi(1, t.accent), pct(n?.cpu),
        "CPU: all processes, averaged over cores", t, mono))
      .child(this.row("mem", "Mem", this.mem, 100, ansi(5, t.accent), pct(n?.mem),
        "Memory used: active + wired + compressed", t, mono))
      .child(this.row("net", "Net", this.net, null, ansi(6, t.accent),
        n ? `↓${rate(n.down)} ↑${rate(n.up)}` : "…", "Network, all en* interfaces, per second; scale is the last two minutes' peak", t, mono))
      .child(this.row("disk", "Disk", this.disk, null, ansi(3, t.accent),
        n ? `${rate(n.disk)}/s ${n.used}%` : "…", "Disk I/O on disk0 per second, and how full the data volume is", t, mono));
  }
}

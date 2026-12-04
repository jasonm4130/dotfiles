// Pull requests: every open PR Jason authored, across repos, sorted by what
// needs him. One read-only GitHub GraphQL query through `gh`; a click opens
// the PR in the browser. Nothing here writes to GitHub.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, settings, props, closeOverlay, checking, window } from "herdr";

const EVERY = 5 * 60000;
const FIRST = 50;
const QUERY = `query{search(query:"is:pr is:open author:@me archived:false sort:updated-desc",type:ISSUE,first:${FIRST}){issueCount nodes{... on PullRequest{number title isDraft url updatedAt reviewDecision mergeable repository{name} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`;

// Where a PR belongs and the word that says why. Unknown mergeability is neutral:
// GitHub computes it lazily and often reports UNKNOWN for quiet PRs.
function place(p) {
  const ci = p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null;
  if (p.isDraft) return { group: "drafts", why: ci === "FAILURE" || ci === "ERROR" ? "failing" : null, ci };
  if (ci === "FAILURE" || ci === "ERROR") return { group: "attention", why: "failing", ci };
  if (p.mergeable === "CONFLICTING") return { group: "attention", why: "conflict", ci };
  if (p.reviewDecision === "CHANGES_REQUESTED") return { group: "attention", why: "changes", ci };
  if (ci === "PENDING" || ci === "EXPECTED") return { group: "running", why: "running", ci };
  return { group: "ready", why: null, ci };
}

const GROUPS = [
  { id: "attention", label: "Needs you", tone: "blocked" },
  { id: "running", label: "Checks running", tone: "working" },
  { id: "ready", label: "Ready", tone: "done" },
  { id: "drafts", label: "Drafts", tone: "idle" },
];

function ago(iso, now) {
  const m = Math.round((now - Date.parse(iso)) / 60000);
  if (m < 60) return `${Math.max(m, 1)}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

const FIXTURE = {
  issueCount: 4,
  nodes: [
    { number: 9, title: "fix: restore the corpus checks", isDraft: false, url: "https://github.com/", updatedAt: new Date().toISOString(), reviewDecision: null, mergeable: "MERGEABLE", repository: { name: "coach" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } },
    { number: 42, title: "feat: a pending change", isDraft: false, url: "https://github.com/", updatedAt: new Date().toISOString(), reviewDecision: null, mergeable: "UNKNOWN", repository: { name: "runner" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] } },
    { number: 7, title: "chore: ready to merge", isDraft: false, url: "https://github.com/", updatedAt: new Date().toISOString(), reviewDecision: null, mergeable: "MERGEABLE", repository: { name: "stash" }, commits: { nodes: [] } },
    { number: 159, title: "ci: a draft", isDraft: true, url: "https://github.com/", updatedAt: new Date().toISOString(), reviewDecision: null, mergeable: "UNKNOWN", repository: { name: "ships-log" }, commits: { nodes: [] } },
  ],
};

export default class Prs extends View {
  init(_props, cx) {
    this.prs = [];
    this.total = 0;
    this.at = 0;
    this.busy = false;
    this.error = null;
    this.open = { drafts: localStorage.getItem("drafts.open") === "1" };
    if (checking()) { this.take(FIXTURE); this.at = Date.now(); return; }
    this.refresh(cx);
    cx.timer.every(60000, (cx) => {
      if (window()?.visible === false) return;
      if (Date.now() - this.at > EVERY) this.refresh(cx);
      else cx.notify();
    });
  }

  take(search) {
    this.total = search.issueCount ?? 0;
    this.prs = (search.nodes ?? []).filter((p) => p?.number).map((p) => ({ ...p, ...place(p) }));
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", ["api", "graphql", "-f", `query=${QUERY}`], { timeout: 30000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || `gh exited ${r.code}`);
        this.take(JSON.parse(r.stdout).data.search);
        this.error = null;
        this.at = Date.now();
      } catch (e) {
        this.error = String(e?.message ?? e).split("\n")[0];
      }
      this.busy = false;
      cx.notify();
    });
  }

  row(p, t, mono, now) {
    return h_flex().id(`pr-${p.repository.name}-${p.number}`).h(30).flex_none().px(8).gap(10).items_center().rounded(7)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(`${p.repository.name} #${p.number}: ${p.title}`)
      .on_click(() => { exec("open", [p.url]).catch(() => {}); })
      .child(div().w(84).flex_none().truncate().text_size(11.5).text_color(t.muted).child(p.repository.name))
      .child(div().flex_1().min_w(0).truncate().text_color(p.isDraft ? t.muted : t.foreground).child(p.title))
      .when(Boolean(p.why), (el) => el.child(div().flex_none().text_size(11).text_color(p.why === "running" ? t.working : t.blocked).child(p.why)))
      .child(div().w(30).flex_none().text_right().font_family(mono).text_size(11).text_color(t.dim).child(ago(p.updatedAt, now)));
  }

  group(g, t, mono, now) {
    const list = this.prs.filter((p) => p.group === g.id);
    if (!list.length) return null;
    const foldable = g.id === "drafts";
    const shown = !foldable || this.open.drafts;
    return v_flex().gap(1)
      .child(h_flex().id(`g-${g.id}`).h(26).px(8).gap(8).items_center()
        .when(foldable, (el) => el.cursor_pointer().on_click((_e, cx) => {
          this.open.drafts = !this.open.drafts;
          localStorage.setItem("drafts.open", this.open.drafts ? "1" : "0");
          cx.notify();
        }))
        .child(div().size(6).rounded(3).bg(t[g.tone]))
        .child(div().text_size(11).text_color(t.dim).child(g.label))
        .child(div().font_family(mono).text_size(11).text_color(t.dim).child(String(list.length)))
        .when(foldable, (el) => el.child(div().text_size(11).text_color(t.dim).child(shown ? "hide" : "show"))))
      .when(shown, (el) => el.children(list.map((p) => this.row(p, t, mono, now))));
  }

  render(cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const now = Date.now();
    const overlay = props()?.overlay;
    const count = this.prs.length < this.total ? `${this.prs.length} of ${this.total}` : String(this.total);
    const age = this.at ? (now - this.at < 60000 ? "just now" : `${ago(new Date(this.at).toISOString(), now)} ago`) : "";
    return v_flex().id("root").size_full().min_h(0).overflow_hidden().text_size(12.5)
      .when(Boolean(overlay), (el) => el.bg(t.popover))
      .child(h_flex().id("prs-head").flex_none().h(36).px(14).gap(8).items_center().cursor_pointer()
        .tooltip("Refresh")
        .on_click((_e, cx) => this.refresh(cx))
        .child(div().font_medium().text_color(t.foreground).child("Pull requests"))
        .child(div().font_family(mono).text_size(11).text_color(t.muted).child(this.at ? count : ""))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.busy ? "reading…" : age))
        .when(Boolean(overlay), (el) => el.child(div().id("prs-close").text_size(11).text_color(t.muted).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); closeOverlay(overlay); }).child("Close"))))
      .when(Boolean(this.error), (el) => el.child(div().px(14).pb(6).text_size(11).text_color(t.blocked).truncate().tooltip(this.error).child(this.error)))
      .child(v_flex().id("prs-list").flex_1().min_h(0).overflow_y_scroll().px(6).pb(8).gap(6)
        .when(!this.prs.length, (el) => el.child(div().px(8).py(6).text_color(t.dim).child(this.busy ? "Reading GitHub…" : this.at ? "No open pull requests" : "")))
        .children(GROUPS.map((g) => this.group(g, t, mono, now)).filter(Boolean)));
  }
}

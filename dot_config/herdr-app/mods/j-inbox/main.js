// Inbox: what is waiting on Jason, most urgent first.
//   Agents   blocked or erroring (live from herdr), then ones that finished unseen.
//   People   PRs where his review is requested, and open threads that mention him.
//   PRs      his open PRs, failing / conflicting / changes-requested first, then CI running.
// GitHub is one read-only GraphQL query through `gh`; a click opens the item in
// the browser, or jumps to the agent. Nothing here writes to GitHub.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, agents, theme, settings, checking, window } from "herdr";

const EVERY = 5 * 60000;

function query(now) {
  const since = new Date(now - 7 * 86400000).toISOString().slice(0, 10);
  const who = "author{login __typename} repository{name}";
  return `query{
    mine:search(query:"is:pr is:open author:@me archived:false sort:updated-desc",type:ISSUE,first:40){nodes{... on PullRequest{number title isDraft url updatedAt reviewDecision mergeable repository{name} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}
    reviews:search(query:"is:pr is:open review-requested:@me archived:false sort:updated-desc",type:ISSUE,first:20){nodes{... on PullRequest{number title url updatedAt ${who}}}}
    mentions:search(query:"is:open mentions:@me -author:@me archived:false updated:>=${since} sort:updated-desc",type:ISSUE,first:20){nodes{... on PullRequest{number title url updatedAt ${who}} ... on Issue{number title url updatedAt ${who}}}}
  }`;
}

// Why one of his PRs needs him, if it does. Unknown mergeability is neutral.
function why(p) {
  const ci = p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null;
  if (ci === "FAILURE" || ci === "ERROR") return { tone: "blocked", word: "failing" };
  if (p.mergeable === "CONFLICTING") return { tone: "blocked", word: "conflict" };
  if (p.reviewDecision === "CHANGES_REQUESTED") return { tone: "blocked", word: "changes" };
  if (ci === "PENDING" || ci === "EXPECTED") return { tone: "working", word: "running" };
  return null;
}

function ago(ms, now) {
  const m = Math.round((now - ms) / 60000);
  if (m < 60) return `${Math.max(m, 0)}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

const FIXTURE = {
  mine: { nodes: [
    { number: 9, title: "fix: restore the corpus checks", isDraft: false, url: "https://github.com/", updatedAt: new Date().toISOString(), mergeable: "MERGEABLE", repository: { name: "coach" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } },
    { number: 42, title: "feat: a pending change", isDraft: false, url: "https://github.com/", updatedAt: new Date().toISOString(), mergeable: "UNKNOWN", repository: { name: "runner" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] } },
  ] },
  reviews: { nodes: [{ number: 35, title: "Add a battery view", url: "https://github.com/", updatedAt: new Date().toISOString(), author: { login: "someone" }, repository: { name: "wattop" } }] },
  mentions: { nodes: [] },
};

export default class Inbox extends View {
  init(_props, cx) {
    this.gh = null;
    this.at = 0;
    this.busy = false;
    this.error = null;
    this.quiet = localStorage.getItem("quiet.open") === "1";
    this.bots = localStorage.getItem("bots.open") === "1";
    if (checking()) { this.gh = FIXTURE; this.at = Date.now(); return; }
    this.refresh(cx);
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
      try {
        const r = await exec("gh", ["api", "graphql", "-f", `query=${query(Date.now())}`], { timeout: 30000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || `gh exited ${r.code}`);
        this.gh = JSON.parse(r.stdout).data;
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e).split("\n")[0];
      }
      this.at = Date.now();
      this.busy = false;
      cx.notify();
    });
  }

  head(label, count, tone, t, mono) {
    return h_flex().h(24).px(8).gap(8).items_center()
      .child(div().size(6).rounded(3).bg(t[tone] ?? t.dim))
      .child(div().text_size(11).text_color(t.dim).child(label))
      .child(div().font_family(mono).text_size(11).text_color(t.dim).child(String(count)));
  }

  // One line: a short source on the left, what it is, a status word, how old.
  line(id, source, title, word, tone, age, tip, onClick, t, mono) {
    return h_flex().id(id).h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .tooltip(tip).on_click(onClick)
      .child(div().w(72).flex_none().truncate().text_size(11.5).text_color(t.muted).child(source))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(title))
      .when(Boolean(word), (el) => el.child(div().flex_none().text_size(11).text_color(t[tone] ?? t.muted).child(word)))
      .child(div().w(26).flex_none().text_right().font_family(mono).text_size(11).text_color(t.dim).child(age));
  }

  section(id, label, tone, items, t, mono) {
    if (!items.length) return null;
    return v_flex().id(id).gap(1).child(this.head(label, items.length, tone, t, mono)).children(items);
  }

  render(_cx) {
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const now = Date.now();
    const open = (url) => () => { exec("open", [url]).catch(() => {}); };
    const focus = (a) => () => run("agent.focus", { terminal: a.address });

    const live = checking() ? [] : agents();
    const stuck = live.filter((a) => a.status === "blocked" || a.status === "error")
      .map((a) => this.line(`a-${a.address}`, a.space_name, a.title || a.app || a.address,
        a.status === "blocked" ? "asking" : "error", "blocked",
        a.since ? ago(a.since, now) : "", `${a.space_name} / ${a.tab_name}: ${a.title}`, focus(a), t, mono));
    const finished = live.filter((a) => a.status === "done")
      .map((a) => this.line(`d-${a.address}`, a.space_name, a.title || a.app || a.address, "done", "done",
        a.since ? ago(a.since, now) : "", `${a.space_name} / ${a.tab_name}: finished while you were away`, focus(a), t, mono));

    const gh = this.gh;
    const person = (kind) => (n) => this.line(`${kind}-${n.repository.name}-${n.number}`, n.repository.name, n.title,
      kind === "r" ? "review" : "@you", "working", ago(Date.parse(n.updatedAt), now),
      `${n.repository.name}#${n.number} by ${n.author?.login ?? "?"}`, open(n.url), t, mono);
    // Bots (Renovate, Dependabot) asking for review are not people: fold them away.
    const isBot = (n) => n.author?.__typename === "Bot";
    const reviews = (gh?.reviews?.nodes ?? []).filter((n) => n?.number);
    const bots = reviews.filter(isBot);
    const people = [
      ...reviews.filter((n) => !isBot(n)).map(person("r")),
      ...(gh?.mentions?.nodes ?? []).filter((n) => n?.number && !isBot(n)).map(person("m")),
    ];
    const mine = (gh?.mine?.nodes ?? []).filter((p) => p?.number && !p.isDraft).map((p) => ({ p, w: why(p) }));
    const prLine = ({ p, w }) => this.line(`p-${p.repository.name}-${p.number}`, p.repository.name, p.title, w?.word, w?.tone,
      ago(Date.parse(p.updatedAt), now), `${p.repository.name}#${p.number}`, open(p.url), t, mono);
    const broken = mine.filter((x) => x.w?.tone === "blocked").map(prLine);
    const running = mine.filter((x) => x.w?.tone === "working").map(prLine);
    const quiet = mine.filter((x) => !x.w);

    const needs = stuck.length + people.length + broken.length;
    const age = this.at ? (now - this.at < 60000 ? "just now" : `${ago(this.at, now)} ago`) : "";
    return v_flex().id("root").size_full().min_h(0).overflow_hidden().text_size(12.5)
      .child(h_flex().id("inbox-head").flex_none().h(40).px(14).gap(8).items_center().cursor_pointer()
        .tooltip("Refresh GitHub").on_click((_e, cx) => this.refresh(cx))
        .child(div().font_medium().text_color(t.foreground).child("Inbox"))
        .child(div().font_family(mono).text_size(11).text_color(needs ? t.blocked : t.muted).child(needs ? `${needs} need you` : "all clear"))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.busy ? "reading…" : age)))
      .when(Boolean(this.error), (el) => el.child(div().px(14).pb(6).text_size(11).text_color(t.blocked).truncate().tooltip(this.error).child(this.error)))
      .child(v_flex().id("inbox-list").flex_1().min_h(0).overflow_y_scroll().px(6).pb(10).gap(8)
        .when(!needs && !finished.length && !running.length, (el) => el.child(div().px(8).py(6).text_color(t.dim).child(this.at ? "Nothing waiting on you." : "Reading…")))
        .children([
          this.section("s-stuck", "Agents asking", "blocked", stuck, t, mono),
          this.section("s-people", "People", "working", people, t, mono),
          this.section("s-broken", "Your PRs: broken", "blocked", broken, t, mono),
          this.section("s-running", "CI running", "working", running, t, mono),
          this.section("s-done", "Agents finished", "done", finished, t, mono),
        ].filter(Boolean))
        .when(bots.length > 0, (el) => el.child(v_flex().id("s-bots").gap(1)
          .child(h_flex().id("bots-head").cursor_pointer().on_click((_e, cx) => {
            this.bots = !this.bots;
            localStorage.setItem("bots.open", this.bots ? "1" : "0");
            cx.notify();
          }).child(this.head(`Dependency updates  ${this.bots ? "hide" : "show"}`, bots.length, "idle", t, mono)))
          .when(this.bots, (el) => el.children(bots.map(person("r"))))))
        .when(quiet.length > 0, (el) => el.child(v_flex().id("s-quiet").gap(1)
          .child(h_flex().id("quiet-head").cursor_pointer().on_click((_e, cx) => {
            this.quiet = !this.quiet;
            localStorage.setItem("quiet.open", this.quiet ? "1" : "0");
            cx.notify();
          }).child(this.head(`Your PRs: green  ${this.quiet ? "hide" : "show"}`, quiet.length, "idle", t, mono)))
          .when(this.quiet, (el) => el.children(quiet.map(prLine))))));
  }
}

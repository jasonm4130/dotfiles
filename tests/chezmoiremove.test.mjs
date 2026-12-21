// A path in .chezmoiremove that the source also manages works on a fresh machine
// and then fails every later apply with "inconsistent state", once the target
// exists. It has happened twice (~/.claude/mcp, ~/.claude/agents).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = join(import.meta.dirname, "..");

test(".chezmoiremove never lists a path the source manages", () => {
  const home = mkdtempSync(join(tmpdir(), "chezmoiremove-"));
  try {
    const opts = { env: { ...process.env, HOME: home }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
    execFileSync("chezmoi", ["init", `--source=${source}`, "--promptDefaults"], opts);
    const managed = execFileSync("chezmoi", ["managed", `--source=${source}`], opts).split("\n").filter(Boolean);
    assert.ok(managed.includes(".claude/settings.json"), "managed list looks wrong");
    const removed = readFileSync(join(source, ".chezmoiremove"), "utf8")
      .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    const clash = removed.filter((r) => managed.some((m) => m === r || m.startsWith(`${r}/`)));
    assert.deepEqual(clash, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

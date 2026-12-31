import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveLabels } from "./archive-labels.mjs";
import { formatMessage } from "./message-catalog.mjs";

const terms = { "本机共享项目": "Shared project", "工作树 {0}": "Worktree {0}", "新会话": "New session", "设置": "Settings" };
const tr = (key, ...args) => formatMessage(terms[key] ?? key, ...args);
const names = rows => archiveLabels(rows, tr, "en");
const a = { id: "a", title: "Check {1} $&", workspace: "/sample/east/apps/demo" };
const b = { ...a, id: "b", workspace: "/sample/west/apps/demo" };

test("archive labels use distinct project suffixes across the full list and preserve literal names", () => {
  const c = { id: "c", workspace: "/sample/设置", title: "设置" };
  const labels = names([a, b, c]);
  assert.deepEqual([...labels.projects.values()], ["east/apps/demo", "west/apps/demo", "设置"]);
  assert.equal(labels.sessions.get("c").description, "设置");
  assert.notEqual(labels.sessions.get("a").description, labels.sessions.get("b").description);
  assert.ok(labels.sessions.get("a").description.includes(a.title));
  for (const [id, label] of names([c, b, a]).sessions) assert.deepEqual(label, labels.sessions.get(id));
});

test("paths are compared as components, including roots, Windows paths and a literal backslash on POSIX", () => {
  const paths = ["/demo", "/long/demo", "D:\\a\\code", "C:\\a\\code", "/tmp/a\\b", "/", "/tmp/__proto__"];
  const labels = names(paths.map((workspace, id) => ({ id: String(id), workspace })));
  assert.deepEqual([...labels.projects.values()], ["/demo", "long/demo", "D:\\a\\code", "C:\\a\\code", "a\\b", "/", "__proto__"]);
});

test("matching project, worktree and session names remain distinguishable after a poll", () => {
  const first = { ...a, worktree: "release" };
  const other = { ...first, id: "c" };
  const rows = [first, other, { ...b, worktree: "release" }];
  const { sessions } = names(rows);
  assert.equal(new Set([...sessions.values()].map(item => item.description)).size, 3);
  assert.notEqual(sessions.get("a").title, sessions.get("c").title);
  for (const [id, label] of names(rows.slice().reverse()).sessions) {
    assert.deepEqual(label, sessions.get(id));
    assert.ok(label.description.includes("Worktree release"));
  }
});

test("unknown client mounts use localized names and never expose their IDs in labels", () => {
  const mount = prefix => "/run/cage-client-projects/" + prefix.repeat(32);
  const rows = [{ ...a, workspace: mount("a") }, { ...b, workspace: mount("b") }];
  const { projects, sessions } = names(rows);
  assert.equal(new Set(projects.values()).size, 2);
  for (const label of [...projects.values(), ...[...sessions.values()].map(s => s.description)]) {
    assert.ok(label.includes("Shared project"));
    assert.doesNotMatch(label, /cage-client-projects|[ab]{32}/);
  }
  assert.deepEqual(names(rows.slice().reverse()).projects, projects);
});

test("numbered labels do not reuse a session title or an accessible name supplied by the user", () => {
  const rows = ["Review", "Review", "Review #1", "Review #1", "Review #2", "Review · demo", "Review · demo #1"]
    .map((title, index) => ({ id: String(index), workspace: "/sample/demo", title }));
  const { sessions } = names(rows);
  for (const key of ["title", "description"]) {
    assert.equal(new Set([...sessions.values()].map(item => item[key])).size, rows.length, key);
  }
  assert.equal(sessions.get("4").title, "Review #2");
  assert.deepEqual(names(rows.slice().reverse()).sessions, sessions);
});

test("reordering several projects with repeated titles never reassigns numbers", () => {
  const rows = [a, b, { ...a, id: "c" }, { ...b, id: "d" }];
  const first = names(rows);
  assert.deepEqual(names(rows.slice().reverse()).sessions, first.sessions);
});

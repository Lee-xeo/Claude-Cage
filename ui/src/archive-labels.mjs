import { isClientProjectPath, sharedProjectName } from "./workspace-state.mjs";

function groupByLabel(labels) {
  const groups = new Map();
  for (const [id, label] of labels) {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(id);
  }
  return groups;
}

// Append numbers to the title, not the project or worktree. Reserve both
// literal names and complete labels, so a user-provided "Review #1" wins.
function numberDuplicates(names, locale, context = new Map()) {
  const full = new Map();
  for (const [id, name] of names) full.set(id, name + (context.get(id) || ""));
  const duplicates = [];
  for (const ids of groupByLabel(full).values()) {
    if (ids.length > 1) for (const id of ids) duplicates.push(id);
  }
  if (!duplicates.length) return;
  const used = new Set([...names.values(), ...full.values()]);
  const counters = new Map();
  const numbers = new Intl.NumberFormat(locale);
  // Poll order and filtering must not decide which session is #1.
  for (const id of duplicates.sort()) {
    const name = names.get(id);
    const detail = context.get(id) || "";
    let n = counters.get(name) || 0;
    let title;
    do { title = `${name} #${numbers.format(++n)}`; }
    while (used.has(title) || used.has(title + detail));
    counters.set(name, n);
    used.add(title);
    used.add(title + detail);
    names.set(id, title);
  }
}

function projectLabels(paths, tr, locale) {
  // Count shared path endings once for the whole catalog. A local mount ID
  // is a transport detail, never a project name or a disambiguating suffix.
  const endings = new Map();
  const projects = new Map();
  const partsByPath = new Map();
  for (const path of paths) {
    const parts = isClientProjectPath(path)
      ? [sharedProjectName(path, tr)]
      : path.split(path.startsWith("/") ? "/" : /[\\/]/).filter(Boolean);
    partsByPath.set(path, parts);
    let children = endings;
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i];
      if (!children.has(part)) children.set(part, { count: 0, children: new Map() });
      const node = children.get(part);
      node.count++;
      children = node.children;
    }
  }
  for (const [path, parts] of partsByPath) {
    if (isClientProjectPath(path)) {
      projects.set(path, parts[0]);
      continue;
    }
    let children = endings;
    let i = parts.length - 1;
    for (; i >= 0; i--) {
      const node = children.get(parts[i]);
      if (node.count === 1) break;
      children = node.children;
    }
    projects.set(path, i < 0 ? path : parts.slice(i).join(path.includes("/") ? "/" : "\\"));
  }
  numberDuplicates(projects, locale);
  return projects;
}

export function archiveLabels(rows, tr, locale) {
  const projects = projectLabels(new Set(rows.map(item => item.workspace)), tr, locale);
  const titles = new Map();
  const worktrees = new Map();
  const context = new Map();
  for (const row of rows) {
    const worktree = row.worktree ? ` · ${tr("工作树 {0}", row.worktree)}` : "";
    titles.set(row.id, row.title || tr("新会话"));
    worktrees.set(row.id, worktree);
    context.set(row.id, `${worktree} · ${projects.get(row.workspace)}`);
  }
  numberDuplicates(titles, locale, context);

  // Keep short accessible names unless they collide with another short or
  // fully qualified name, including a literal title containing the separator.
  const sessions = new Map();
  const short = new Map();
  const qualified = new Set();
  for (const { id, workspace } of rows) {
    const title = titles.get(id);
    const description = title + context.get(id);
    qualified.add(description);
    short.set(id, title + worktrees.get(id));
    sessions.set(id, { title, project: projects.get(workspace), description });
  }
  for (const [label, ids] of groupByLabel(short)) {
    if (ids.length === 1 && !qualified.has(label)) sessions.get(ids[0]).description = label;
  }
  return { projects, sessions };
}

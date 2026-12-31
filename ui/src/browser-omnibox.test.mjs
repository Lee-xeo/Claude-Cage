import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAddressSuggestions,
  completeDotCom,
  findInlineCompletion,
  looksLikeURLInput,
} from "./browser-omnibox.mjs";

test("common site prefix suggests domain suffix and inline completion", () => {
  const items = buildAddressSuggestions({ query: "you" });
  assert.equal(items[0].kind, "site");
  assert.equal(items[0].url, "https://www.youtube.com/");
  assert.equal(items.at(-1).kind, "search");

  const inline = findInlineCompletion("you", items);
  assert.deepEqual(inline, {
    text: "youtube.com",
    suffix: "tube.com",
    url: "https://www.youtube.com/",
  });
});

test("favorites, history and open tabs merge and outrank generic sites", () => {
  const now = 1_700_000_000_000;
  const items = buildAddressSuggestions({
    query: "git",
    now,
    activeTabId: "tab-current",
    tabs: [
      { id: "tab-current", kind: "web", url: "https://github.com/current", title: "Current" },
      { id: "tab-other", kind: "web", url: "https://github.com/Lee-xeo/Claude-Cage", title: "Claude Cage" },
    ],
    favorites: [
      { id: "f1", url: "https://github.com/", title: "My GitHub" },
    ],
    history: [
      { id: "h1", url: "https://github.com/Lee-xeo/Claude-Cage/issues/774", title: "Issue 774", lastVisitTime: now - 60_000, visitCount: 5 },
      { id: "h2", url: "http://127.0.0.1:18080/?folder=/work", title: "Editor", lastVisitTime: now, visitCount: 99 },
    ],
  });
  assert.equal(items[0].kind, "favorite");
  assert.equal(items[0].url, "https://github.com/");
  assert.ok(items.some(item => item.kind === "tab" && item.tabId === "tab-other"));
  assert.ok(!items.some(item => item.url.includes("127.0.0.1:18080")));
});

test("malformed rows do not hide valid suggestions or become clickable", () => {
  const bad = { url: "https://sample.example/bad", title: { text: "sample" } };
  const good = { url: "https://sample.example/good", id: 7, visitCount: "2", title: null };
  const items = buildAddressSuggestions({
    query: "sample",
    favorites: [bad],
    tabs: [{ ...bad, kind: "web" }],
    history: [bad, { ...good, id: {}, url: bad.url }, good],
    allowSearch: false,
  });
  assert.deepEqual(items.map(item => item.url), [good.url]);
  assert.equal(items[0].title, "sample.example");
});

test("publicOnly mode filters private addresses and omits search fallback when disabled", () => {
  const items = buildAddressSuggestions({
    query: "local",
    publicOnly: true,
    allowSearch: false,
    favorites: [
      { id: "f1", url: "http://localhost:3000/app", title: "Local App" },
      { id: "f2", url: "https://local.example.com/", title: "Public Local" },
    ],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].url, "https://local.example.com/");
  assert.equal(looksLikeURLInput("localhost:3000", { publicOnly: true }), null);
  assert.equal(looksLikeURLInput("localhost:3000", { publicOnly: false }), "http://localhost:3000/");
});

test("completeDotCom appends .com for bare host labels only", () => {
  assert.equal(completeDotCom("youtube"), "https://www.youtube.com/");
  assert.equal(completeDotCom("Claude"), "https://www.claude.com/");
  assert.equal(completeDotCom("youtube.com"), null);
  assert.equal(completeDotCom("hello world"), null);
  assert.equal(completeDotCom("https://youtube"), null);
});

test("explicit secure URL is not replaced by a different saved destination", () => {
  const favorites = [
    { id: "old-http", url: "http://example.test/docs", title: "Old HTTP" },
    { id: "www", url: "https://www.example.test/docs", title: "WWW site" },
    { id: "slash", url: "https://example.test/docs/", title: "Trailing slash" },
  ];
  const options = {query: "https://example.test/docs", favorites, publicOnly: true, allowSearch: false};
  const suggestions = buildAddressSuggestions(options);
  assert.equal(suggestions[0].kind, "url");
  assert.equal(suggestions[0].url, "https://example.test/docs");
  assert.ok(suggestions.some(item => item.url === "http://example.test/docs"));
  assert.ok(suggestions.some(item => item.url === "https://www.example.test/docs"));
  assert.ok(suggestions.some(item => item.url === "https://example.test/docs/"));
});

test("a hostname with a numeric port is suggested as a URL, not a scheme", () => {
  const query = "example.test:8443/docs";
  assert.equal(looksLikeURLInput(query, {publicOnly: true}), "https://example.test:8443/docs");
  assert.equal(buildAddressSuggestions({query, publicOnly: true, allowSearch: false})[0]?.url, "https://example.test:8443/docs");
  assert.equal(looksLikeURLInput("localhost.example.test:8443", {publicOnly:true}), "https://localhost.example.test:8443/");
  assert.equal(looksLikeURLInput("example.test:99999", {publicOnly:true}), null);
  assert.equal(looksLikeURLInput("localhost:3000", {publicOnly:true}), null);
  assert.equal(looksLikeURLInput("127.0.0.1:18080", {publicOnly:true}), null);
  assert.equal(looksLikeURLInput("javascript:123", {publicOnly:true}), null);
});

test("the same destination still merges after normalizing host and default port", () => {
  const suggestions = buildAddressSuggestions({
    query: "https://example.test/docs",
    favorites: [{id:"favorite", url:"https://EXAMPLE.test:443/docs", title:"Saved"}],
    history: [{id:"history", url:"https://example.test/docs", title:"Visited", visitCount:1}],
    publicOnly:true, allowSearch:false,
  });
  assert.equal(suggestions.length, 1);
  assert.equal(new URL(suggestions[0].url).href, "https://example.test/docs");
});

test("the exact visited destination wins over a similarly displayed bookmark", () => {
  const suggestions = buildAddressSuggestions({
    query: "https://example.test/docs",
    favorites: [{id:"old", url:"http://example.test/docs", title:"Docs"}],
    history: [{id:"new", url:"https://example.test/docs", title:"Docs"}],
    publicOnly:true, allowSearch:false,
  });
  assert.equal(suggestions[0].url, "https://example.test/docs");
  assert.deepEqual(suggestions.map(item => item.displayURL), ["https://example.test/docs", "http://example.test/docs"]);
});

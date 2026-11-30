import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";

const dist = resolve(process.argv[2] || "docs");
const read = (path) => readFileSync(resolve(dist, path), "utf8");
const fallback = new JSDOM(read("404.html"), { url: "https://3dlocalprint.com/pay/test-entry" });
const head = fallback.window.document.head;
const referrer = head.querySelector('meta[name="referrer"][content="no-referrer"]');
const alias = [...head.querySelectorAll("script[src]")].find((element) =>
  element.src === "https://3dlocalprint.com/pay-path-alias.js");
assert.ok(referrer && alias);
for (const resource of head.querySelectorAll("script[src], link[rel=stylesheet], link[rel=modulepreload]")) {
  assert.ok(referrer.compareDocumentPosition(resource) & fallback.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "no-referrer must precede requests from the token-bearing URL");
}
const token = "Aa0_" + "b".repeat(17) + "-";
const target = "/pay/#" + token;
const script = read(new URL(alias.src).pathname.slice(1));
function route(input) {
  const location = new URL(input, "https://3dlocalprint.com/");
  const redirects = [];
  location.replace = (url) => redirects.push(url);
  runInNewContext(script, { window: { location } });
  return redirects;
}
for (const path of [`/pay/${token}`, `/pay/${token}/?redirect=https://example.test#ignored`]) {
  assert.deepEqual(route(path), [target]);
}
for (const path of [target, "/pay/", "/pay/index.html", "/pay/" + token.slice(1),
  "/pay/" + token + "x", "/pay/" + token + "/another", "/pay/%41" + token.slice(1),
  "/pay/" + token.replace("-", "!"), "/product/" + token, "/404.html"]) {
  assert.deepEqual(route(path), [], path);
}
const pay = new JSDOM(read("pay/index.html"), { url: "https://3dlocalprint.com" + target });
assert.equal(pay.window.location.hash, "#" + token);
assert.ok(pay.window.document.querySelector("#homeCartRoot"));
assert.ok(pay.window.document.querySelector('meta[name=referrer][content=no-referrer]'));
fallback.window.close();
pay.window.close();
console.log("PASS: published checkout path alias, fragment compatibility, early referrer policy and rejection of malformed paths");

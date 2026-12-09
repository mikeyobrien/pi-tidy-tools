import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("mini markdown renders bold, lists, code — and never raw HTML", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render("**Not stable.**\n\n- GPU0 99% / 20GB\n- down 5h");
  assert.match(out, /<strong>Not stable\.<\/strong>/);
  assert.match(out, /<ul><li>GPU0 99% \/ 20GB<\/li><li>down 5h<\/li><\/ul>/);
  assert.ok(!out.includes("<script>"), "raw html must not pass through");
});

test("markdown escapes injected html and scripts", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render(
    '<img src=x onerror=alert(1)> "<script>alert(2)</script>"'
  );
  assert.ok(!out.includes("<img"), "injected tags must be escaped");
  assert.ok(!out.includes("<script>"), "injected scripts must be escaped");
  assert.match(out, /&lt;img/);
});

test("markdown renders https images as lazy imgs sized to the bubble", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render("![GPU rack](https://example.com/rack.png)");
  assert.match(
    out,
    /<img src="https:\/\/example\.com\/rack\.png" alt="GPU rack" loading="lazy" \/>/
  );
});

test("non-https image markdown does not become an img tag", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render("![cat](http://example.com/cat.png)");
  assert.ok(!out.includes("<img"), "http URLs must not render as images");
});

test("raw img tags still cannot pass through as html", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render('<img src="https://evil.example/x.png">');
  assert.ok(!out.includes("<img src="), "raw img must stay escaped");
  assert.match(out, /&lt;img/);
});

test("renderInline keeps pills inline: links yes, images no", async () => {
  await import("../public/md.js");
  const { renderInline } = globalThis.PiMd;
  const out = renderInline(
    "Fix **auth** now — see `docs/x.md` and [spec](https://example.com/s). ![pic](https://example.com/p.png)"
  );
  assert.match(out, /<strong>auth<\/strong>/);
  assert.match(out, /<code>docs\/x\.md<\/code>/);
  assert.match(
    out,
    /<a href="https:\/\/example\.com\/s" target="_blank" rel="noopener noreferrer">spec<\/a>/
  );
  assert.ok(!out.includes("<img"), "pills must not render images");
  assert.ok(!out.includes("<ul>"), "no block elements in inline output");
  assert.ok(!renderInline("<b>x</b>").includes("<b>"));
});

test("parts helpers: grouping, badges — browser script contract", async () => {
  await import("../public/parts.js");
  const { groupConsecutiveTools, summarizeToolGroup } = globalThis.Parts;
  const parts: TurnPartItem[] = [
    { type: "text", text: "checking" },
    { type: "tool", toolCallId: "1", tool: "bash", label: "ls", status: "ok" },
    {
      type: "tool",
      toolCallId: "2",
      tool: "edit",
      label: "x.md",
      status: "error",
    },
    { type: "text", text: "done" },
    {
      type: "tool",
      toolCallId: "3",
      tool: "bash",
      label: "tail",
      status: "running",
    },
  ];
  const groups = groupConsecutiveTools(parts);
  assert.equal(groups.length, 4);
  assert.equal(groups[0].type, "text");
  assert.equal(groups[1].type, "toolgroup");
  if (groups[1].type === "toolgroup") {
    assert.deepEqual(
      groups[1].tools.map((t) => t.toolCallId),
      ["1", "2"]
    );
    assert.equal(summarizeToolGroup(groups[1].tools), "2 tools · 1 ok · 1 err");
  }
  assert.equal(groups[3].type, "toolgroup");
});

test("relativeTime rounds now/Nm/Nh/Nd and goes absolute past 7d", async () => {
  await import("../public/parts.js");
  const { relativeTime, absoluteTime } = globalThis.Parts;
  const now = Date.UTC(2026, 7, 31, 12, 0, 0);
  const at = (minutes: number, seconds = 0) =>
    new Date(now - (minutes * 60 + seconds) * 1000).toISOString();
  assert.equal(relativeTime(at(0, 10), now), "now");
  assert.equal(relativeTime(at(12), now), "12m");
  assert.equal(relativeTime(at(90), now), "1h");
  assert.equal(relativeTime(at(60 * 5), now), "5h");
  assert.equal(relativeTime(at(60 * 30), now), "1d");
  assert.equal(relativeTime(at(60 * 24 * 3), now), "3d");
  const nineDaysAgo = at(60 * 24 * 9);
  assert.equal(
    relativeTime(nineDaysAgo, now),
    new Date(nineDaysAgo).toLocaleDateString([], {
      month: "short",
      day: "numeric",
    })
  );
  assert.equal(absoluteTime("not-a-date"), "");
  assert.match(absoluteTime(at(5)), /\d/);
});

test("markdown tables render th/td with escaped cells", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render("| Name | Value |\n| --- | --- |\n| **gpu** | <script> |");
  assert.match(out, /<table>/);
  assert.match(out, /<th[^>]*>Name<\/th><th[^>]*>Value<\/th>/);
  assert.match(out, /<td[^>]*><strong>gpu<\/strong><\/td>/);
  assert.match(out, /&lt;script&gt;/, "raw html in cells stays escaped");
  assert.ok(!out.includes("<script>"));
});

test("markdown table alignment comes from separator colons", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render("| L | C | R |\n| :- | :--: | -: |\n| a | b | c |");
  assert.match(out, /<th style="text-align:left">L<\/th>/);
  assert.match(out, /<th style="text-align:center">C<\/th>/);
  assert.match(out, /<th style="text-align:right">R<\/th>/);
  assert.match(out, /<td style="text-align:center">b<\/td>/);
});

test("malformed table without separator falls back to text", async () => {
  await import("../public/md.js");
  const { render } = globalThis.PiMd;
  const out = render("| Name | Value |\n| no separator follows |\n");
  assert.ok(!out.includes("<table>"), "never half-rendered");
  assert.match(out, /Name \| Value/);
});

test("console retires the legacy text-zone (issue 48 single-source render)", () => {
  const app = readFileSync(
    new URL("../public/app.js", import.meta.url),
    "utf8"
  );
  assert.ok(
    !app.includes('"text-zone"'),
    "the legacy streaming zone must stay retired"
  );
  assert.ok(
    app.includes("bubbleParts"),
    "streaming text renders only through the parts model"
  );
});

test("console DOM lookups match index.html and attachment button triggers the file input", () => {
  const html = readFileSync(
    new URL("../public/index.html", import.meta.url),
    "utf8"
  );
  const app = readFileSync(
    new URL("../public/app.js", import.meta.url),
    "utf8"
  );
  const definedIds = new Set([
    ...[...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]),
    ...[...app.matchAll(/\.id\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]),
  ]);
  for (const match of app.matchAll(
    /(?:document\.getElementById|\$id)\(\s*["']([^"']+)["']\s*\)/g
  )) {
    assert.ok(
      definedIds.has(match[1]),
      `app.js looks up #${match[1]}, which is not defined in index.html or created in app.js`
    );
  }
  assert.match(
    app,
    /document\.getElementById\("composer-attach"\)\?\.addEventListener\(\s*"click"[\s\S]*?composer-image/,
    "clicking #composer-attach must trigger #composer-image"
  );
});

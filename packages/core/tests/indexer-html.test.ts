/**
 * The HTML reader: one realistic results table, the selector subset it promises,
 * and every refusal that subset defines.
 *
 * The fixture is the shape a private tracker's search page actually returns —
 * a table whose rows carry a title link, a size, a seeder count and a category.
 * The refusal table is as important as the matching tests: an unsupported
 * selector must fail loudly with a sentence, because an empty result from a
 * selector the reader did not understand would be read by a definition as "this
 * page has no releases."
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { IndexerError } from "../src/indexers/types.js";
import {
  parseHtml,
  selectAll,
  selectFirst,
  selectorProblem,
  textContent,
  type HtmlNode,
} from "../src/indexers/definition/html.js";

const RESULTS = `<!doctype html>
<html>
  <head><title>Results</title></head>
  <body>
    <div id="main" class="wrapper">
      <table class="results">
        <thead>
          <tr><th>Title</th><th>Size</th><th>Seeds</th><th>Category</th></tr>
        </thead>
        <tbody>
          <tr class="row" data-id="7">
            <td class="title extra"><a href="/torrent/7" title="View">Some.Release.2024.1080p</a></td>
            <td class="size">1.2 GB</td>
            <td class="seeders"><span data-x="abc">42</span></td>
            <td class="category">Movies</td>
          </tr>
          <tr class="row" data-id="8">
            <td class="title"><a href="/torrent/8">Other.Release.2023.720p</a></td>
            <td class="size">700 MB</td>
            <td class="seeders"><span data-x="xyz">7</span></td>
            <td class="category">TV</td>
          </tr>
        </tbody>
      </table>
      <img src="/static/logo.png" alt="">
    </div>
  </body>
</html>`;

function must(node: HtmlNode | null): HtmlNode {
  assert.ok(node !== null, "expected a matching node");
  return node;
}

function tags(nodes: readonly HtmlNode[]): string[] {
  return nodes.map((node) => node.tag);
}

function attr(node: HtmlNode, name: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : undefined;
}

test("a results table gives one node per row with title, size, seeders and category cells", () => {
  const doc = parseHtml(RESULTS);
  assert.equal(doc.tag, "#root");
  assert.deepEqual(tags(doc.children), ["html"]);

  const rows = selectAll(doc, "table.results > tbody tr");
  assert.equal(rows.length, 2);

  const first = rows[0];
  assert.ok(first !== undefined);
  assert.equal(first.tag, "tr");
  assert.equal(attr(first, "class"), "row");
  assert.equal(attr(first, "data-id"), "7");

  const titleCell = must(selectFirst(first, "td.title"));
  assert.equal(titleCell.text, "");
  assert.deepEqual(tags(titleCell.children), ["a"]);
  const anchor = titleCell.children[0];
  assert.ok(anchor !== undefined);
  assert.equal(attr(anchor, "href"), "/torrent/7");
  assert.equal(attr(anchor, "title"), "View");
  assert.equal(textContent(anchor), "Some.Release.2024.1080p");

  assert.equal(textContent(must(selectFirst(first, "td.size"))), "1.2 GB");
  assert.equal(textContent(must(selectFirst(first, "td.seeders span"))), "42");
  assert.equal(textContent(must(selectFirst(first, "td.category"))), "Movies");

  // Cell boundaries are real boundaries: without them this would read
  // "Some.Release.2024.1080p1.2 GB42Movies".
  assert.equal(textContent(first), "Some.Release.2024.1080p 1.2 GB 42 Movies");
});

test("textContent collapses whitespace, keeps source order and separates block boundaries", () => {
  const spaced = parseHtml("<div>  Hello\n\t <b>world</b>  again </div>");
  const spacedDiv = must(selectFirst(spaced, "div"));
  // `text` is the aggregate of this node's direct runs, not the first run.
  assert.equal(spacedDiv.text, "  Hello\n\t   again ");
  assert.equal(textContent(spacedDiv), "Hello world again");

  const doc = parseHtml(
    `<div id="t">` +
      `<p class="inline"><span>a</span><span>b</span></p>` +
      `<table><tbody><tr><td>A</td><td>B</td></tr></tbody></table>` +
      `<p class="break">x<br>y</p>` +
      `<p class="mixed">a<b>b</b>c</p>` +
      `</div>`,
  );
  assert.equal(textContent(must(selectFirst(doc, "p.inline"))), "ab");
  assert.equal(textContent(must(selectFirst(doc, "tr"))), "A B");
  assert.equal(textContent(must(selectFirst(doc, "p.break"))), "x y");
  assert.equal(textContent(must(selectFirst(doc, "p.mixed"))), "abc");
  assert.equal(textContent(must(selectFirst(doc, "#t"))), "ab A B x y abc");
});

test("every supported attribute operator matches", () => {
  const doc = parseHtml(
    `<div id="attrs">` +
      `<a href="/torrent/7" data-kind="movie">x</a>` +
      `<img src="/static/logo.png">` +
      `<span data-x="abcdef"></span>` +
      `<i data-id="7"></i>` +
      `<b lang="en-US"></b>` +
      `</div>`,
  );

  assert.equal(selectAll(doc, "a[href]").length, 1);
  assert.equal(selectAll(doc, 'a[href="/torrent/7"]').length, 1);
  assert.equal(selectAll(doc, 'a[href^="/torrent"]').length, 1);
  assert.equal(selectAll(doc, 'img[src$=".png"]').length, 1);
  assert.equal(selectAll(doc, 'span[data-x*="cde"]').length, 1);
  assert.equal(selectAll(doc, '[data-id="7"]').length, 1);
  assert.equal(selectAll(doc, '[data-id="8"]').length, 0);
  assert.equal(selectAll(doc, "a[data-kind=movie]").length, 1);
  assert.equal(selectAll(doc, "[data-kind='movie']").length, 1);
  assert.equal(selectAll(doc, "a[data-kind^=mov]").length, 1);
  assert.equal(selectAll(doc, 'b[lang$="-US"]').length, 1);
  assert.equal(selectAll(doc, 'b[lang*="n-U"]').length, 1);
});

test("child and descendant combinators mean different things", () => {
  const doc = parseHtml(RESULTS);
  assert.equal(selectAll(doc, "table.results > tbody tr").length, 2);
  assert.equal(selectAll(doc, "table.results > tr").length, 0);
  assert.equal(selectAll(doc, "table.results tr").length, 3);
  assert.equal(selectAll(doc, "table.results > tbody > tr").length, 2);
  assert.equal(selectAll(doc, "tbody tr").length, 2);
  assert.equal(selectAll(doc, "div#main > table").length, 1);
  assert.equal(selectAll(doc, "div#main table").length, 1);
  assert.equal(selectAll(doc, "table.results > thead tr").length, 1);
});

test("tag and attribute names ignore case while class and id values do not", () => {
  const doc = parseHtml(RESULTS);
  assert.equal(selectAll(doc, "TABLE.results").length, 1);
  assert.equal(selectAll(doc, "table.RESULTS").length, 0);
  assert.equal(selectAll(doc, "DIV#main").length, 1);
  assert.equal(selectAll(doc, "div#Main").length, 0);
  assert.equal(selectAll(doc, '[DATA-ID="7"]').length, 1);

  assert.equal(selectAll(doc, ".row").length, 2);
  assert.equal(selectAll(doc, ".ROW").length, 0);
  assert.equal(selectAll(doc, "td.title.extra").length, 1);
  assert.equal(selectAll(doc, "td.title.missing").length, 0);

  // A compound may order its parts freely.
  assert.equal(selectAll(doc, "tr[data-id].row").length, 2);
  assert.equal(selectAll(doc, "[data-id].row").length, 2);
  assert.equal(selectAll(doc, "tr.row[data-id='8']").length, 1);
  assert.equal(selectAll(doc, "#main.wrapper").length, 1);
  assert.equal(selectFirst(doc, "#missing"), null);
});

test("comments, doctype, processing instructions and script/style markup are skipped", () => {
  const doc = parseHtml(
    `<!doctype html><?xml version="1.0"?>` +
      `<div id="body">a<!-- <span class="hidden">no</span> -->b` +
      `<script>if (a < b) { document.write("</div>"); }</script>` +
      `<style>.x > y { color: red }</style>` +
      `<span class="after">c</span></div>`,
  );

  assert.equal(selectAll(doc, "span.hidden").length, 0);
  assert.equal(selectAll(doc, "doctype").length, 0);
  assert.equal(selectAll(doc, "div#body").length, 1, "a </div> inside script must not close the div");
  assert.equal(selectAll(doc, "div#body > span.after").length, 1);

  const script = must(selectFirst(doc, "script"));
  assert.equal(script.children.length, 0);
  assert.equal(script.text, 'if (a < b) { document.write("</div>"); }');
  assert.equal(selectAll(doc, "script span").length, 0);

  const style = must(selectFirst(doc, "style"));
  assert.equal(style.children.length, 0);
  assert.equal(style.text, ".x > y { color: red }");

  const body = must(selectFirst(doc, "div#body"));
  assert.equal(body.text, "ab", "text around the skipped comment is kept, the comment is not");
});

test("unquoted, boolean, duplicate and cross-quoted attributes are read", () => {
  const doc = parseHtml(
    `<div id="attrs">` +
      `<span class=title data-id=7 hidden></span>` +
      `<a title='He said "hi"' data-q="It's fine">x</a>` +
      `<div class="first" class="second" data-x=a data-x=b></div>` +
      `</div>`,
  );

  const span = must(selectFirst(doc, "span"));
  assert.equal(attr(span, "class"), "title");
  assert.equal(attr(span, "data-id"), "7");
  assert.equal(attr(span, "hidden"), "");
  assert.deepEqual(Object.keys(span.attrs).sort(), ["class", "data-id", "hidden"]);

  const anchor = must(selectFirst(doc, "a"));
  assert.equal(attr(anchor, "title"), 'He said "hi"');
  assert.equal(attr(anchor, "data-q"), "It's fine");

  const duplicate = must(selectFirst(doc, "div#attrs > div"));
  assert.equal(attr(duplicate, "class"), "first");
  assert.equal(attr(duplicate, "data-x"), "a");
});

test("entities are decoded in text and attribute values", () => {
  const doc = parseHtml(
    `<p title="Tom &amp; Jerry &#39;quoted&#39;">` +
      `Fish &amp; Chips &#x1f41f; &lt;tag&gt; &quot;ok&quot; &apos;yes&apos; ` +
      `&nbsp;end &#123;x&#125; &bogus;</p>`,
  );
  const paragraph = must(selectFirst(doc, "p"));
  assert.equal(attr(paragraph, "title"), "Tom & Jerry 'quoted'");
  assert.equal(
    paragraph.text,
    'Fish & Chips \u{1F41F} <tag> "ok" \'yes\' \u00A0end {x} &bogus;',
  );
  assert.equal(
    textContent(paragraph),
    'Fish & Chips \u{1F41F} <tag> "ok" \'yes\' end {x} &bogus;',
  );
});

test("stray close tags are ignored, unclosed tags stay open, and the nearest ancestor closes", () => {
  const mixed = parseHtml("</p><div><span>a</div><p>b</p></div>");
  assert.deepEqual(tags(mixed.children), ["div", "p"]);
  assert.deepEqual(tags(must(selectFirst(mixed, "div")).children), ["span"]);
  assert.equal(textContent(must(selectFirst(mixed, "div"))), "a");
  assert.equal(selectAll(mixed, "div").length, 1, "the trailing unmatched </div> closes nothing");

  const nested = parseHtml("<div id=outer><div id=inner>inner</div>outer</div>");
  assert.equal(selectAll(nested, "div").length, 2);
  assert.equal(textContent(must(selectFirst(nested, "#inner"))), "inner");
  assert.equal(textContent(must(selectFirst(nested, "#outer"))), "inner outer");

  const unclosed = parseHtml("<div><span>text");
  const div = must(selectFirst(unclosed, "div"));
  assert.deepEqual(tags(div.children), ["span"]);
  assert.equal(div.text, "");
  assert.equal(textContent(must(selectFirst(unclosed, "span"))), "text");

  const crossed = parseHtml("<div><p>a</div>");
  assert.deepEqual(tags(must(selectFirst(crossed, "div")).children), ["p"]);
  assert.equal(textContent(must(selectFirst(crossed, "p"))), "a");
});

test("void elements and self-closing tags never take children", () => {
  const doc = parseHtml(
    `<div id="v"><br><img src=x><input type=text disabled><hr><span>end</span></div>`,
  );
  const div = must(selectFirst(doc, "div#v"));
  assert.deepEqual(tags(div.children), ["br", "img", "input", "hr", "span"]);
  for (const child of div.children.slice(0, 4)) {
    assert.equal(child.children.length, 0, `${child.tag} must not take children`);
  }
  assert.equal(attr(must(selectFirst(doc, "img")), "src"), "x");
  assert.equal(attr(must(selectFirst(doc, "input")), "disabled"), "");
  assert.equal(selectAll(doc, "[disabled]").length, 1);

  const broken = parseHtml("<div>a<br></br>b</div>");
  const br = must(selectFirst(broken, "br"));
  assert.equal(br.children.length, 0);
  assert.deepEqual(tags(must(selectFirst(broken, "div")).children), ["br"]);
  assert.equal(textContent(must(selectFirst(broken, "div"))), "a b");

  const selfClosed = parseHtml("<div><section/><span>x</span></div>");
  assert.deepEqual(tags(must(selectFirst(selfClosed, "div")).children), ["section", "span"]);
  assert.equal(must(selectFirst(selfClosed, "section")).children.length, 0);

  const spaced = parseHtml("<div><br /><span>x</span></div>");
  assert.deepEqual(tags(must(selectFirst(spaced, "div")).children), ["br", "span"]);

  const allVoid = [
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
  ];
  for (const tag of allVoid) {
    const parsed = parseHtml(`<div><${tag}><span>x</span></div>`);
    const children = must(selectFirst(parsed, "div")).children;
    assert.deepEqual(tags(children), [tag, "span"], tag);
    assert.equal(children[0]?.children.length, 0, `${tag} must not take children`);
  }
});

test("a literal < that does not start markup is text", () => {
  const doc = parseHtml("<p>1 < 2 and 3 < 4</p>");
  assert.equal(textContent(must(selectFirst(doc, "p"))), "1 < 2 and 3 < 4");
});

test("600 nested tags parse and traverse without recursion", () => {
  const depth = 600;
  const doc = parseHtml("<div>".repeat(depth) + "deep" + "</div>".repeat(depth));
  assert.equal(selectAll(doc, "div").length, depth);
  assert.equal(textContent(doc), "deep");

  let levels = 1;
  let node = must(selectFirst(doc, "div"));
  let child = node.children[0];
  while (child !== undefined) {
    levels += 1;
    node = child;
    child = child.children[0];
  }
  assert.equal(levels, depth);
  assert.equal(node.text, "deep");
});

test("supported selectors have no problem", () => {
  const supported = [
    "div",
    "td.title",
    "#main",
    "a[href]",
    'a[href^="/torrent"]',
    'img[src$=".png"]',
    'span[data-x*="abc"]',
    '[data-id="7"]',
    "td.title[data-id]",
    ".row[data-id='7']",
    "table.results > tbody tr",
    "table.results>tbody>tr",
    "A[HREF]",
    "[DATA-ID=7]",
    "tr.row[data-id]",
    "a[href = '/torrent/7']",
  ];
  for (const selector of supported) {
    assert.equal(selectorProblem(selector), null, selector);
  }
});

test("every unsupported selector returns a sentence and selectAll throws TypeError", () => {
  const doc = parseHtml(RESULTS);
  const cases: ReadonlyArray<readonly [string, RegExp]> = [
    [":nth-child(2)", /pseudo/i],
    ["td:first-child", /pseudo/i],
    ["div:not(.row)", /pseudo/i],
    ["*", /universal/i],
    ["div + span", /sibling/i],
    ["div ~ span", /sibling/i],
    ["div, span", /group/i],
    ["[data-id~=7]", /~=/],
    ["[lang|=en]", /\|=/],
    ["div !important", /!/],
    ["", /empty/i],
    ["   ", /empty/i],
    ["a[href", /closing/i],
    ["a[href='/x]", /quote/i],
    ['[data-x="abc]', /quote/i],
    ["div >", /ends with/i],
    ["> div", /empty compound/i],
    ["div > > span", /empty compound/i],
    ["a[href^=]", /bare/i],
    ["a[href=/x#y]", /bare/i],
    ["div..x", /class/i],
    ["div#  ", /id/i],
  ];

  for (const [selector, pattern] of cases) {
    const problem = selectorProblem(selector);
    assert.ok(problem !== null, `expected a refusal for ${JSON.stringify(selector)}`);
    if (problem === null) continue;
    assert.match(problem, pattern, `wrong reason for ${JSON.stringify(selector)}: ${problem}`);
    assert.match(
      problem,
      /^[A-Z].*\.$/,
      `a refusal is a sentence for ${JSON.stringify(selector)}: ${problem}`,
    );
    assert.throws(
      () => selectAll(doc, selector),
      (error: unknown) => {
        assert.ok(error instanceof TypeError, `expected TypeError for ${JSON.stringify(selector)}`);
        assert.equal(error.message, problem);
        return true;
      },
    );
  }
});

test("a document with more elements than the parser bound is refused, not rendered", () => {
  // The byte cap usually arrives first; this proves the node backstop without a
  // 2 MiB fixture. Each pair is two elements, so the loop crosses 65 536 well
  // inside the size a compact hostile page can reach.
  const source = "<b>x</b>".repeat(70_000);
  assert.throws(
    () => parseHtml(source),
    (error: unknown) => {
      assert.ok(IndexerError.is(error), "expected an IndexerError");
      assert.equal(error.kind, "invalid-response");
      assert.match(error.message, /more than 65536 elements/);
      return true;
    },
  );
});

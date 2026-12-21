import { describe, expect, it } from "bun:test";
import { markdownToStorage, storageToMarkdown } from "./markdown.js";

// Public, synthetic storage only. Cloud adds attributes to every task element.
const task = (body: string, status = "incomplete") =>
  `<ac:task ac:local-id="task"><ac:task-id>123</ac:task-id><ac:task-uuid>fixture-uuid</ac:task-uuid><ac:task-status ac:local-id="status">${status}</ac:task-status><ac:task-body ac:local-id="body">${body}</ac:task-body></ac:task>`;
const list = (body: string) => `<ac:task-list ac:local-id="list">${body}</ac:task-list>`;
// Ignore Turndown's bullet spacing, but retain task state, order and depth.
const taskShape = (markdown: string) => [...markdown.matchAll(/^( *)[*+-] +\[([ x])\] *(.*)$/gm)]
  .map(([, indent, state, body]) => ({ depth: indent.length / 4, done: state === "x", body: body.trim() }));

describe("native Confluence task-list export", () => {
  it("round-trips nested, checked and empty tasks through the existing inline renderer", () => {
    const markdown = "- [ ] Parent **bold**\n" +
      "    - [x] `code` [link](https://example.com/?a=1&b=2)\n" +
      "        - [X]\n    - [ ]\n- [x] Last\n- [ ]\n";
    const storage = markdownToStorage(markdown);
    expect(storage.match(/<ac:task>/g)).toHaveLength(6);
    expect(storage.match(/<ac:task-status>complete<\/ac:task-status>/g)).toHaveLength(3);
    expect(storage).toContain("<strong>bold</strong>");
    expect(storage).toContain("<code>code</code>");
    expect(storage).not.toMatch(/<\/?(?:ul|li|label|input)\b/);
    const pulled = storageToMarkdown(storage);
    const expected = [
      { depth: 0, done: false, body: "Parent **bold**" },
      { depth: 1, done: true, body: "`code` [link](https://example.com/?a=1&b=2)" },
      { depth: 2, done: true, body: "" },
      { depth: 1, done: false, body: "" },
      { depth: 0, done: true, body: "Last" },
      { depth: 0, done: false, body: "" },
    ];
    expect(taskShape(pulled)).toEqual(expected);
    expect(taskShape(storageToMarkdown(markdownToStorage(pulled)))).toEqual(expected);
  });

  it("retains mixed ordinary items, loose task paragraphs and non-task marker examples", () => {
    const markdown = "- ordinary\n- [ ] Parent\n\n    continuation\n\n    - [x] Child\n\n    tail\n\n- other\n";
    const storage = markdownToStorage(markdown);
    const pulled = storageToMarkdown(storage);
    expect(storage).toMatch(/<li>\s*<p>ordinary<\/p>/);
    expect(storage).toMatch(/<li>\s*<p>other<\/p>/);
    expect(taskShape(pulled)).toEqual([
      { depth: 0, done: false, body: "Parent" },
      { depth: 1, done: true, body: "Child" },
    ]);
    expect(pulled).toMatch(/\n    continuation/);
    expect(pulled).toMatch(/\n    tail/);
    const examples = markdownToStorage("- \\[ ] literal\n- `[ ] code`\n\n```text\n- [x] example\n```\n");
    expect(examples).not.toContain("<ac:task>");
    expect(examples).toContain("<code>[ ] code</code>");
    expect(examples).toContain("- [x] example");
  });

  it("handles alternate bullet markers and preserves numbering of ordinary ordered siblings", () => {
    for (const bullet of ["+", "*", "1."]) {
      expect(taskShape(storageToMarkdown(markdownToStorage(`${bullet} [ ]\n${bullet} [X]\n`))))
        .toEqual([{ depth: 0, done: false, body: "" }, { depth: 0, done: true, body: "" }]);
    }
    const storage = markdownToStorage("3. before\n4. [ ] task\n5. after\n");
    expect(storage).toContain('<ol start="3">');
    expect(storage).toContain('<ol start="5">');
    expect(storageToMarkdown(storage)).toContain("5.  after");
  });
});

describe("native Confluence task-list import", () => {
  it("accepts attributes, completion states, empty and missing bodies without leaking metadata", () => {
    const storage = list(task("Open") + task("Done", " Complete ") +
      '<ac:task data-id="empty"><ac:task-status>incomplete</ac:task-status><ac:task-body ac:local-id="empty"/></ac:task>' +
      '<ac:task><ac:task-id>456</ac:task-id><ac:task-status>complete</ac:task-status></ac:task>');
    const markdown = storageToMarkdown(storage);
    expect(taskShape(markdown)).toEqual([
      { depth: 0, done: false, body: "Open" },
      { depth: 0, done: true, body: "Done" },
      { depth: 0, done: false, body: "" },
      { depth: 0, done: true, body: "" },
    ]);
    expect(markdown).not.toContain("fixture-uuid");
    expect(markdown).not.toContain("123");
    expect(markdown).not.toContain("456");
  });

  it("attaches sibling task-lists to their preceding task at every depth", () => {
    const storage = "<p>Before</p>" + list(task("Parent") + "\n" + list(task("Child", "complete") +
      list(task("Grandchild")) + task("Second child")) + task("Next parent", "complete")) +
      "<p>Between</p>" + list(task("Independent")) + "<p>After</p>";
    const markdown = storageToMarkdown(storage);
    expect(taskShape(markdown)).toEqual([
      { depth: 0, done: false, body: "Parent" },
      { depth: 1, done: true, body: "Child" },
      { depth: 2, done: false, body: "Grandchild" },
      { depth: 1, done: false, body: "Second child" },
      { depth: 0, done: true, body: "Next parent" },
      { depth: 0, done: false, body: "Independent" },
    ]);
    expect(markdown).toStartWith("Before\n");
    expect(markdown).toContain("Between");
    expect(markdown).toEndWith("After\n");
  });

  it("preserves body-nested tasks and text after them as parent content", () => {
    const markdown = storageToMarkdown(list(task("Before" + list(task("Child", "complete")) + "After <strong>bold</strong>")));
    expect(taskShape(markdown)).toEqual([
      { depth: 0, done: false, body: "Before" },
      { depth: 1, done: true, body: "Child" },
    ]);
    expect(markdown).toMatch(/\n    After \*\*bold\*\*/);
    expect(markdown.indexOf("Before")).toBeLessThan(markdown.indexOf("Child"));
    expect(markdown.indexOf("Child")).toBeLessThan(markdown.indexOf("After"));
  });

  it("preserves inline code, links, entities and formatting through the existing renderer", () => {
    const body = '<strong>Bold</strong> <em>italic</em> <code>x &lt; y &amp;&amp; z</code> <a href="https://example.com/?a=1&amp;b=2">link</a>';
    const markdown = storageToMarkdown(list(task(body)));
    expect(taskShape(markdown)[0].body).toBe('**Bold** *italic* `x < y && z` [link](https://example.com/?a=1&b=2)');
    // The existing flat-task push path still round-trips formatting and state.
    expect(taskShape(storageToMarkdown(markdownToStorage(markdown)))).toEqual(taskShape(markdown));
  });

  for (const quote of ['"', "'"]) {
    for (const delimiter of [">", "&gt;", "&amp;gt;"]) {
      it(`preserves ${delimiter} in ${quote}-quoted link and non-link attributes`, () => {
        const otherQuote = quote === '"' ? "'" : '"';
        const body = `<span title=${quote}a ${delimiter} b ${otherQuote}quoted${otherQuote}${quote}><strong>text</strong></span> ` +
          `<a title=${quote}a ${delimiter} b${quote} href=${quote}https://example.com/?q=a${delimiter}b&amp;c=2${quote}>link</a>`;
        const expectedBody = `**text** [link](https://example.com/?q=a${delimiter === "&amp;gt;" ? "&gt;" : "\\>"}b&c=2 "a ${delimiter === "&amp;gt;" ? "&gt;" : ">"} b")`;
        // Previously supported un-attributed flat lists must not regress either.
        const flat = `<ac:task-list><ac:task><ac:task-status>incomplete</ac:task-status><ac:task-body>${body}</ac:task-body></ac:task></ac:task-list>`;
        expect(taskShape(storageToMarkdown(flat))).toEqual([
          { depth: 0, done: false, body: expectedBody },
        ]);
        expect(taskShape(storageToMarkdown(list(task("Parent") + list(task(body, "complete")) + task(""))))).toEqual([
          { depth: 0, done: false, body: "Parent" },
          { depth: 1, done: true, body: expectedBody },
          { depth: 0, done: false, body: "" },
        ]);
      });
    }
  }

  it("leaves text, comments and CDATA untouched while normalizing quoted attributes", () => {
    const body = '<span title="a > b">text &gt; &amp;gt;</span><!-- title="a > b" -->' +
      '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[<span title="a > b"> &gt; &amp;]]></ac:plain-text-body></ac:structured-macro>';
    const markdown = storageToMarkdown(list(task(body)));
    expect(taskShape(markdown)[0]).toEqual({ depth: 0, done: false, body: "text > &gt;" });
    expect(markdown).toContain('<span title="a > b"> &gt; &amp;');
    expect(markdown).not.toContain('<!--');
  });

  it("does not interpret tag examples in comments, CDATA, code or quoted attributes as list boundaries", () => {
    const markdown = storageToMarkdown(list(task('<code>&lt;ac:task-list&gt;</code><!-- <ac:task-list> --> <span title="a &gt; b">text</span>')));
    expect(taskShape(markdown)).toEqual([{ depth: 0, done: false, body: "`<ac:task-list>` text" }]);
    const code = '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[<ac:task-list>example</ac:task-list>]]></ac:plain-text-body></ac:structured-macro>';
    expect(storageToMarkdown(code + list(task("Actual")))).toContain("<ac:task-list>example</ac:task-list>");
    expect(taskShape(storageToMarkdown(code + list(task("Actual"))))).toHaveLength(1);
  });

  it("retains attachments and macros inside task bodies", () => {
    const body = '<ac:image><ri:attachment ri:filename="diagram.png"/></ac:image> <ac:structured-macro ac:name="status"><ac:parameter ac:name="title">Ready</ac:parameter><ac:parameter ac:name="colour">Green</ac:parameter></ac:structured-macro>';
    const markdown = storageToMarkdown(list(task(body)));
    expect(markdown).toContain("![");
    expect(markdown).toContain("diagram.png");
    expect(markdown).toContain("Ready");
    expect(taskShape(markdown)).toHaveLength(1);
  });
});

import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Exercise the real normal-pull CLI, never the user's HOME or an Atlassian site.
const CLI = fileURLToPath(new URL("../index.ts", import.meta.url));
const PAGE_ID = "78002";
const task = (body: string, status = "incomplete") => `<ac:task ac:local-id="task"><ac:task-id>1</ac:task-id><ac:task-uuid>synthetic</ac:task-uuid><ac:task-status>${status}</ac:task-status><ac:task-body ac:local-id="body">${body}</ac:task-body></ac:task>`;
const list = (body: string) => `<ac:task-list ac:local-id="list">${body}</ac:task-list>`;
const storage = "<p>Before</p>" + list(task("Parent <strong>bold</strong>") +
  list(task(`<code>x &amp; y</code> <span title='a > b "quoted"'>text</span> <a href="https://example.com/?q=a>b&amp;c=2">link</a> <a href='https://example.com/?q=a&gt;b&amp;c=2'>encoded</a>`, "complete")) +
  task("")) + "<p>After</p>";
let server: ReturnType<typeof Bun.serve>;
let sandbox: string;
let home: string;
let tree: string;
const writes: string[] = [];

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "atlcli-task-import-"));
  home = join(sandbox, "home");
  tree = join(sandbox, "docs");
  await mkdir(join(home, ".atlcli"), { recursive: true });
  await mkdir(tree);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method !== "GET") {
        writes.push(`${req.method} ${path}`);
        return new Response("Read-only fixture", { status: 405 });
      }
      if (path === `/rest/api/content/${PAGE_ID}`) return Response.json({
        id: PAGE_ID, type: "page", title: "Task Import Fixture", space: { key: "DOCSY" },
        version: { number: 3, when: "2026-07-20T00:00:00.000Z" }, ancestors: [],
        history: { createdDate: "2026-07-19T00:00:00.000Z", createdBy: { accountId: "fixture", displayName: "Fixture" } },
        metadata: { labels: { results: [] }, properties: {} },
        body: { storage: { value: storage, representation: "storage" } },
        _links: { webui: `/pages/${PAGE_ID}` },
      });
      if (path === `/rest/api/content/${PAGE_ID}/child/attachment`) return Response.json({ results: [], size: 0 });
      return new Response("Not found", { status: 404 });
    },
  });
  await writeFile(join(home, ".atlcli/config.json"), JSON.stringify({
    currentProfile: "stub",
    profiles: { stub: { name: "stub", baseUrl: server.url.origin, deploymentType: "data-center", auth: { type: "bearer" }, space: "DOCSY" } },
  }));
});

afterAll(async () => {
  server?.stop(true);
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

async function cli(args: string[]): Promise<string> {
  const proc = Bun.spawn([process.execPath, "--conditions=development", "run", CLI, ...args, "--json"], {
    cwd: tree,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: process.env.TMPDIR,
      ATLCLI_API_TOKEN: "synthetic-token",
      ATLCLI_DISABLE_UPDATE_CHECK: "1",
    },
    stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]);
  expect(exitCode, `${stdout}${stderr}`).toBe(0);
  return stdout;
}

it("normal docs pull preserves attributed nested tasks and its unchanged replay writes nothing remotely", async () => {
  await cli(["wiki", "docs", "init", ".", "--page-id", PAGE_ID, "--space", "DOCSY"]);
  await cli(["wiki", "docs", "pull", "--skip-user-check"]);
  const files = (await readdir(tree)).filter(file => file.endsWith(".md"));
  expect(files).toHaveLength(1);
  const first = await readFile(join(tree, files[0]), "utf8");
  expect(first).toContain("[ ]  Parent **bold**");
  expect(first).toContain('`x & y` text [link](https://example.com/?q=a\\>b&c=2) [encoded](https://example.com/?q=a\\>b&c=2)');
  expect(first).toMatch(/^    [*+-] +\[x\] +`x & y` text /m);
  expect(first.match(/^\s*[*+-] +\[[ x]\]/gm)).toHaveLength(3);
  expect(first).toMatch(/^[*+-] +\[ \]\s*$/m);
  await cli(["wiki", "docs", "pull", "--skip-user-check"]);
  expect(await readFile(join(tree, files[0]), "utf8")).toBe(first);
  expect((await readdir(tree)).filter(file => file.endsWith(".md"))).toEqual(files);
  const status = JSON.parse(await cli(["wiki", "docs", "status"]));
  expect(status.stats.synced).toBe(1);
  expect(status.stats.localModified).toBe(0);
  expect(writes).toEqual([]);
}, 60_000);

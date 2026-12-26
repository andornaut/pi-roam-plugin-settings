// Production loading coverage for the central Plugin settings app. The pinned Pi sync checkout is staged without
// edits and copied as a package for public contract resolution. The broken Settings kind is generated in scratch and
// uses the same public registration path as a production plugin.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  BACKGROUND_CONTEXT as context,
  type IdOf,
  type KindName,
  plugin,
  type ThingId,
  ThingsList,
  until,
  withTicks,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import {
  makeThing,
  OneThing,
  ServerRuntime,
  thingIdFor,
  Things,
} from "@earendil-works/pi-roam/v1/server";
import {
  DESKTOP,
  ids,
  type OpenedPage,
  openPage,
  owner,
  person,
  Place,
  TEST_MODEL_PROVIDER,
  TEST_PLACES,
  type TestServer,
  thingsStore,
  within,
} from "@earendil-works/pi-roam/v1/testing";

import { PluginSettingsApp } from "../plugin.ts";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURE_ROOT =
  process.env.PLUGIN_SETTINGS_FIXTURE_ROOT ??
  join(ROOT, ".fixture", "pi-roam-pi-sync");
const FIXTURE_SHA = "8f9f6ebb97b53b6657dd6d5e1ef78da81ec5b5ef";
const PI_SYNC_KIND = "andornaut.pi-sync.settings" as KindName;
const BROKEN_KIND = "test.ck0006-broken.settings";
const BY = { kind: "plugin", plugin: ids.plugin("test.ck0006") } as const;
const CONTRACT_SPECIFIER = "@andornaut/pi-roam-pi-sync/contract";

// The check container's user has no passwd entry, and Pi Roam's server asks for its name at the start.
try {
  os.userInfo();
} catch {
  os.userInfo = (() => ({
    uid: process.getuid!(),
    gid: process.getgid!(),
    username: "check",
    homedir: os.homedir(),
    shell: null,
  })) as unknown as typeof os.userInfo;
  syncBuiltinESMExports();
}

type PublicPiSyncContract = {
  readonly PiSyncSettingsKind: any;
  readonly PiSyncSettingsValue: any;
};

type Seen = {
  pi?: WorkspaceId;
  child?: WorkspaceId;
  privateChild?: WorkspaceId;
  rootThing?: ThingId;
  childThing?: ThingId;
  privateThing?: ThingId;
};

let scratch: string;
let previousCwd: string;
let previousAgentDir: string | undefined;
let basePlugins: string[];
let brokenPlugin: string;
let piSync: PublicPiSyncContract;
let removePublicContract: (() => Promise<void>) | undefined;

function declareLegacyValue() {
  return plugin("andornaut.pi-sync").thingValue(
    piSync.PiSyncSettingsKind,
    "value",
    {
      version: 1,
      schema: piSync.PiSyncSettingsValue,
      empty: { agentDir: "" },
    },
  );
}

let legacyValue: ReturnType<typeof declareLegacyValue>;

async function pathExists(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined)) !== undefined;
}

async function verifyFixture(): Promise<void> {
  // Stock copies no Git metadata into its container. The host check-stock verifies the same inputs before startup;
  // a direct local run still verifies them here.
  if (!(await pathExists(join(FIXTURE_ROOT, ".git")))) {
    return;
  }
  const git = async (...args: string[]) =>
    (await execFileAsync("git", ["-C", FIXTURE_ROOT, ...args])).stdout.trim();
  assert.equal(
    await git("rev-parse", "HEAD"),
    FIXTURE_SHA,
    "Pi sync fixture HEAD",
  );
  assert.equal(
    await git("status", "--porcelain"),
    "",
    "Pi sync fixture must be clean",
  );
}

async function copyPlugin(from: string, to: string): Promise<string> {
  await cp(from, to, {
    recursive: true,
    filter: (source) =>
      !/^(?:\.git|node_modules|test|tests|\.worktrees|\.fixture)(?:\/|$)/.test(
        relative(from, source),
      ),
  });
  return to;
}

async function exposePublicContract(): Promise<() => Promise<void>> {
  const target = join(ROOT, "node_modules", "@andornaut", "pi-roam-pi-sync");
  if (await pathExists(target)) {
    assert.equal(
      await realpath(target),
      await realpath(FIXTURE_ROOT),
      "unexpected Pi sync package already installed",
    );
    return async () => {};
  }
  await mkdir(join(ROOT, "node_modules", "@andornaut"), { recursive: true });
  await copyPlugin(FIXTURE_ROOT, target);
  return async () => rm(target, { recursive: true, force: true });
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function source(lines: readonly string[]): string {
  return `${lines.join("\n")}\n`;
}

async function makeBrokenPlugin(stage: string): Promise<string> {
  const root = join(stage, "broken-settings");
  await mkdir(root, { recursive: true });
  const files: Readonly<Record<string, string>> = {
    "package.json": json({
      name: "ck0006-broken-settings",
      private: true,
      type: "module",
    }),
    "plugin.json": json({
      name: "test.ck0006-broken",
      version: "0.0.0",
      title: "Broken settings fixture",
      description: "Test-owned Settings kind whose object fails.",
    }),
    "plugin.ts": source([
      'import { plugin } from "@earendil-works/pi-roam/v1";',
      "",
      'export const brokenPlugin = plugin("test.ck0006-broken");',
    ]),
    "messages.ts": source([
      'import { brokenPlugin } from "./plugin.ts";',
      "",
      "export const messages = brokenPlugin.messages({",
      "  en: {",
      '    title: "Broken settings",',
      '    read: "Read broken settings",',
      "  },",
      "});",
    ]),
    "contract.ts": source([
      'import { obj, str, viewer } from "@earendil-works/pi-roam/v1";',
      "",
      'import { messages } from "./messages.ts";',
      'import { brokenPlugin } from "./plugin.ts";',
      "",
      'export const BrokenSettingsKind = brokenPlugin.thing("settings", {',
      "  version: 1,",
      "  state: { value: str() },",
      "  methods: {},",
      "  ticks: {",
      "    read: {",
      '      label: messages.message("read"),',
      '      gives: ["value"] as const,',
      "      atLeast: viewer,",
      "    },",
      "  },",
      "  input: obj({}),",
      '  seed: { name: "Broken settings", input: {} },',
      "});",
    ]),
    "server.ts": source([
      'import { defineFacet } from "@earendil-works/pi-roam/v1";',
      'import { thingServer } from "@earendil-works/pi-roam/v1/server";',
      "",
      'import { BrokenSettingsKind } from "./contract.ts";',
      "",
      "export default defineFacet((host) => {",
      "  thingServer(host, BrokenSettingsKind, {",
      "    implement: () => {",
      '      throw new Error("ck-0006 broken Settings hold");',
      "    },",
      "  });",
      "});",
    ]),
    "web.tsx": source([
      'import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";',
      'import { SettingsIcon, thingPage } from "@earendil-works/pi-roam/v1/web";',
      "",
      'import { BrokenSettingsKind } from "./contract.ts";',
      'import { messages } from "./messages.ts";',
      "",
      "export default defineFacet((_host, self) => {",
      "  thingPage(self, BrokenSettingsKind, {",
      '    title: messages.message("title"),',
      "    icon: SettingsIcon,",
      "    views: [],",
      '    settings: { component: () => null, read: ["value"] as const },',
      "  });",
      "  self.contribute(Translations, messages.translations);",
      "});",
    ]),
  };
  await Promise.all(
    Object.entries(files).map(([name, text]) =>
      writeFile(join(root, name), text),
    ),
  );
  return root;
}

async function stagePlugins(): Promise<{ base: string[]; broken: string }> {
  const stage = join(scratch, "stage");
  await mkdir(stage, { recursive: true });
  const central = await copyPlugin(ROOT, join(stage, "plugin-settings"));
  const piSyncRoot = await copyPlugin(FIXTURE_ROOT, join(stage, "pi-sync"));
  await mkdir(join(piSyncRoot, "node_modules"), { recursive: true });
  await cp(
    join(FIXTURE_ROOT, "node_modules", "@andornaut"),
    join(piSyncRoot, "node_modules", "@andornaut"),
    { recursive: true },
  );
  const siblings = await Promise.all(
    ["pi-roam-model-filter", "pi-roam-context-autocompact"].map((name) =>
      copyPlugin(
        join(FIXTURE_ROOT, "node_modules", "@andornaut", name),
        join(stage, name),
      ),
    ),
  );
  const broken = await makeBrokenPlugin(stage);
  return {
    base: [central, piSyncRoot, ...siblings, TEST_PLACES, TEST_MODEL_PROVIDER],
    broken,
  };
}

before(async () => {
  previousCwd = process.cwd();
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  scratch = await mkdtemp(join(tmpdir(), "ck0006-production-"));
  process.chdir(scratch);
  const defaultAgent = join(scratch, "default-agent");
  await mkdir(defaultAgent, { recursive: true });
  await writeFile(join(defaultAgent, "settings.json"), '{"theme":"dark"}\n');
  await writeFile(join(defaultAgent, "mcp.json"), '{"mcpServers":{}}\n');
  // eslint-disable-next-line require-atomic-updates -- the setup hook runs alone before any test starts
  process.env.PI_CODING_AGENT_DIR = defaultAgent;
  await verifyFixture();
  removePublicContract = await exposePublicContract();
  piSync = (await import(CONTRACT_SPECIFIER)) as PublicPiSyncContract;
  legacyValue = declareLegacyValue();
  const staged = await stagePlugins();
  basePlugins = staged.base;
  brokenPlugin = staged.broken;
});

after(async () => {
  delete process.env.PI_CODING_AGENT_DIR;
  if (previousAgentDir !== undefined) {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  process.chdir(previousCwd);
  await removePublicContract?.();
  await rm(scratch, { recursive: true, force: true });
});

async function open(
  as: Parameters<typeof openPage>[0]["as"] = owner,
  withBroken = false,
): Promise<OpenedPage> {
  const page = await openPage(
    {
      plugins: withBroken ? [...basePlugins, brokenPlugin] : basePlugins,
      viewport: DESKTOP,
      as,
    },
    context,
  );
  try {
    await page.open(`/?app=${PluginSettingsApp}`);
    return page;
  } catch (error) {
    await page.close(context);
    throw error;
  }
}

async function piOf(server: TestServer): Promise<WorkspaceId> {
  return server.host.root(
    async (ctx) => (await ctx.get(Things, {})).pi({}, ctx),
    context,
  );
}

async function oneThing(server: TestServer, kind: KindName): Promise<ThingId> {
  return server.host.root(async (ctx) => {
    const one = await ctx.get(OneThing, { kind });
    return until(
      one.thing,
      (thing) => thing !== "",
      within(`one ${kind}`, ctx),
    );
  }, context);
}

async function listThings(
  server: TestServer,
  workspace: WorkspaceId,
  kind: KindName,
): Promise<readonly ThingId[]> {
  return server.host.root(async (ctx) => {
    const list = await ctx.get(ThingsList, { workspace, kind, from: "here" });
    const current = await until(
      list.list,
      () => true,
      within(`list ${kind}`, ctx),
    );
    return current.rows.map((row) => row.thing);
  }, context);
}

async function makePiSync(
  server: TestServer,
  workspace: WorkspaceId,
  name: string,
  input: { agentDir?: string },
): Promise<ThingId> {
  return server.host.root(async (ctx) => {
    const made = await makeThing(
      await ctx.get(Things, {}),
      piSync.PiSyncSettingsKind,
      { workspace, name, input, by: BY },
      ctx,
    );
    return made.thing;
  }, context);
}

async function configure(
  server: TestServer,
  thing: ThingId,
  change: { agentDir?: string },
): Promise<unknown> {
  return server.host.root(async (ctx) => {
    const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
    const ref = await ctx.get(piSync.PiSyncSettingsKind.contract, {
      workspace,
      thing,
    });
    const edit = withTicks(ref as any, "edit" as any) as any;
    assert.ok(edit, "Pi Sync Edit tick is granted to server code");
    return edit.configure(change, ctx);
  }, context);
}

async function readAgentDir(
  server: TestServer,
  thing: ThingId,
  expected?: string,
): Promise<string> {
  return server.host.root(async (ctx) => {
    const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
    const ref = await ctx.get(piSync.PiSyncSettingsKind.contract, {
      workspace,
      thing,
    });
    const read = withTicks(ref as any, "read" as any) as any;
    assert.ok(read, "Pi Sync Read tick is granted to server code");
    return until(
      read.agentDir,
      (value) => expected === undefined || value === expected,
      within("Pi Sync agentDir", ctx),
    );
  }, context);
}

function thingSelector(thing: string): string {
  return `[data-plugin-settings-thing=${JSON.stringify(thing)}]`;
}

function placeSelector(workspace: string): string {
  return `[data-plugin-settings-place=${JSON.stringify(workspace)}]`;
}

async function homePlace(
  page: OpenedPage,
  thing: string,
): Promise<string | null> {
  const selector = JSON.stringify(thingSelector(thing));
  return page.browser.evaluate<string | null>(
    `document.querySelector(${selector}).closest("[data-plugin-settings-place]")` +
      '.getAttribute("data-plugin-settings-place")',
  );
}

async function count(page: OpenedPage, selector: string): Promise<number> {
  return page.browser.evaluate(
    `document.querySelectorAll(${JSON.stringify(selector)}).length`,
  );
}

async function replaceInput(
  page: OpenedPage,
  selector: string,
  value: string,
): Promise<void> {
  const at = JSON.stringify(selector);
  await page.browser.wait(`document.querySelector(${at}) !== null`);
  await page.browser.evaluate(
    `(() => { const input = document.querySelector(${at}); input.focus(); input.select(); })()`,
  );
  await page.browser.call("Input.insertText", { text: value });
  await page.browser.evaluate(`document.querySelector(${at}).blur()`);
}

async function close(page: OpenedPage): Promise<void> {
  await page.close(context);
}

it("discovers home and child Settings once with an independent control", async () => {
  const seen: Seen = {};
  const page = await open(async (server, ctx) => {
    const store = await thingsStore(server.host, ctx);
    const child = await store.makeWorkspace(
      {
        kind: Place.name,
        workspace: store.pi,
        name: "Child",
        input: {},
        by: BY,
      },
      ctx,
    );
    const rootThing = await oneThing(server, PI_SYNC_KIND);
    const childThing = await makePiSync(server, child, "Child sync", {
      agentDir: "",
    });
    Object.assign(seen, { pi: store.pi, child, rootThing, childThing });
    return owner(server, ctx);
  });
  try {
    // This independent control also makes a missing Pi sync registration fail by assertion, not by a timeout.
    await page.browser.wait(
      'document.querySelector("[data-compaction-settings]") !== null',
    );
    assert.equal(
      await count(page, thingSelector(seen.rootThing!)),
      1,
      "Pi Sync Settings registration is missing",
    );
    await page.browser.wait(
      'document.querySelectorAll("[data-pi-sync-settings]").length === 2',
    );
    assert.equal(await count(page, "[data-plugin-settings-place]"), 2);
    assert.equal(await count(page, thingSelector(seen.rootThing!)), 1);
    assert.equal(await count(page, thingSelector(seen.childThing!)), 1);
    assert.equal(await homePlace(page, seen.rootThing!), seen.pi);
    assert.equal(await homePlace(page, seen.childThing!), seen.child);
    assert.match(
      await page.browser.text(thingSelector(seen.childThing!)),
      /Pi sync/,
    );
    assert.match(
      await page.browser.text(thingSelector(seen.childThing!)),
      /Child sync/,
    );
    assert.deepEqual(page.browser.errors, []);
  } finally {
    await close(page);
  }
});

it("rejects relative configure and making without a write, then accepts an absolute write", async () => {
  const page = await open();
  try {
    const thing = await oneThing(page.server, PI_SYNC_KIND);
    const before = await readAgentDir(page.server, thing);
    const refused = { code: "andornaut.pi-sync.relative-agent-dir" };
    await assert.rejects(
      configure(page.server, thing, { agentDir: "relative/agent" }),
      refused,
    );
    assert.equal(await readAgentDir(page.server, thing), before);
    const countBefore = (
      await listThings(page.server, await piOf(page.server), PI_SYNC_KIND)
    ).length;
    await assert.rejects(
      makePiSync(page.server, await piOf(page.server), "Relative", {
        agentDir: "./agent",
      }),
      refused,
    );
    assert.equal(
      (await listThings(page.server, await piOf(page.server), PI_SYNC_KIND))
        .length,
      countBefore,
    );
    const absolute = join(scratch, "absolute-agent");
    await mkdir(absolute, { recursive: true });
    assert.deepEqual(
      await configure(page.server, thing, { agentDir: absolute }),
      { agentDir: absolute },
    );
    assert.equal(await readAgentDir(page.server, thing, absolute), absolute);
  } finally {
    await close(page);
  }
});

it("reads a legacy relative agentDir until a valid edit", async () => {
  const absolute = join(scratch, "legacy-agent");
  await mkdir(absolute, { recursive: true });
  await writeFile(join(absolute, "settings.json"), "{}\n");
  await writeFile(join(absolute, "mcp.json"), '{"mcpServers":{}}\n');
  const legacy = relative(process.cwd(), absolute);
  assert.equal(isAbsolute(legacy), false);
  let thing: ThingId | undefined;
  const page = await open(async (server, ctx) => {
    thing = await oneThing(server, PI_SYNC_KIND);
    await server.host.root(async (root) => {
      const one = await root.get(OneThing, { kind: PI_SYNC_KIND });
      const seeded = await until(
        one.thing,
        (id) => id !== "",
        within("legacy Pi Sync thing", root),
      );
      await legacyValue.start(
        seeded as IdOf<typeof piSync.PiSyncSettingsKind>,
        { agentDir: legacy },
        root,
      );
    }, ctx);
    return owner(server, ctx);
  });
  try {
    await page.browser.wait(
      'document.querySelector("input[data-agent-dir]") !== null',
    );
    assert.equal(
      await page.browser.evaluate(
        'document.querySelector("input[data-agent-dir]").value',
      ),
      legacy,
    );
    assert.equal(await readAgentDir(page.server, thing!, legacy), legacy);
    await assert.rejects(
      configure(page.server, thing!, { agentDir: "still-relative" }),
      { code: "andornaut.pi-sync.relative-agent-dir" },
    );
    assert.equal(await readAgentDir(page.server, thing!, legacy), legacy);
    await replaceInput(page, "input[data-agent-dir]", "invalid-relative");
    await page.browser.wait(
      'document.querySelector("[data-pi-sync-settings] [data-error-line]")' +
        '?.textContent.includes("Use an absolute path") === true',
    );
    assert.equal(await readAgentDir(page.server, thing!, legacy), legacy);
    const replacement = join(scratch, "replacement-agent");
    await mkdir(replacement, { recursive: true });
    await replaceInput(page, "input[data-agent-dir]", replacement);
    await page.browser.wait(
      `document.querySelector("input[data-agent-dir]").value === ${JSON.stringify(replacement)}`,
    );
    assert.equal(
      await readAgentDir(page.server, thing!, replacement),
      replacement,
    );
  } finally {
    await close(page);
  }
});

it("renders viewer read-only forms, omits inaccessible places, and removes revoked things", async () => {
  const seen: Seen = {};
  const page = await open(async (server, ctx) => {
    const store = await thingsStore(server.host, ctx);
    const child = await store.makeWorkspace(
      {
        kind: Place.name,
        workspace: store.pi,
        name: "Visible",
        input: {},
        by: BY,
      },
      ctx,
    );
    const privateChild = await store.makeWorkspace(
      {
        kind: Place.name,
        workspace: store.pi,
        name: "Private",
        input: { private: true },
        by: BY,
      },
      ctx,
    );
    const rootThing = await oneThing(server, PI_SYNC_KIND);
    const childThing = await makePiSync(server, child, "Visible sync", {
      agentDir: "",
    });
    const privateThing = await makePiSync(
      server,
      privateChild,
      "Private sync",
      {
        agentDir: "",
      },
    );
    Object.assign(seen, {
      pi: store.pi,
      child,
      privateChild,
      rootThing,
      childThing,
      privateThing,
    });
    return person(
      server,
      { name: "Viewer", in: [store.pi, child], role: "viewer" },
      ctx,
    );
  });
  try {
    await page.browser.wait(
      'document.querySelectorAll("[data-pi-sync-settings]").length === 2',
    );
    assert.equal(await count(page, "input[data-agent-dir]"), 0);
    assert.equal(await count(page, placeSelector(seen.privateChild!)), 0);
    assert.equal(await count(page, thingSelector(seen.privateThing!)), 0);
    assert.equal(await count(page, thingSelector(seen.childThing!)), 1);
    const store = await thingsStore(page.server.host, context);
    await store.setRole(
      {
        workspace: seen.child!,
        party: { kind: "person", person: page.as.person },
        thing: seen.childThing,
        role: "none",
        source: BY,
        by: BY,
      },
      context,
    );
    await page.browser.wait(
      `document.querySelector(${JSON.stringify(thingSelector(seen.childThing!))}) === null`,
    );
    assert.equal(await count(page, thingSelector(seen.rootThing!)), 1);
  } finally {
    await close(page);
  }
});

it("shows kept MCP Settings read only without navigating to a hosted route", async () => {
  let pi: WorkspaceId | undefined;
  const page = await open(async (server, ctx) => {
    pi = await piOf(server);
    await writeFile(
      join(server.dataDir, "mcp.json"),
      JSON.stringify({ mcpServers: { web: { url: "http://127.0.0.1:9" } } }),
    );
    const { config } = (await server.host.registry(ServerRuntime, context))
      .value;
    await config.check(within("kept MCP configuration", ctx));
    return owner(server, ctx);
  });
  try {
    const kept = thingIdFor(pi!, McpServerKind, "web");
    const section = thingSelector(kept);
    await page.browser.wait(
      `document.querySelector(${JSON.stringify(`${section} [data-mcp-kept="pi"]`)} ) !== null`,
    );
    assert.match(
      await page.browser.text(`${section} [data-mcp-kept="pi"]`),
      /127\.0\.0\.1:9/,
    );
    assert.equal(await count(page, `${section} input[data-mcp-url]`), 0);
    assert.equal(await count(page, `${section} [data-things-delete]`), 0);
    assert.equal(await count(page, `${section} [data-things-move-open]`), 0);
    assert.equal(await page.browser.evaluate("location.pathname"), "/");
  } finally {
    await close(page);
  }
});

it("shows a real failed Settings hold without failing the whole list", async () => {
  const page = await open(owner, true);
  try {
    const section = `[data-plugin-settings-kind=${JSON.stringify(BROKEN_KIND)}]`;
    await page.browser.wait(
      `document.querySelector(${JSON.stringify(`${section} [data-error-line]`)}) !== null`,
    );
    assert.match(
      await page.browser.text(`${section} [data-error-line]`),
      /ck-0006 broken Settings hold/,
    );
    await page.browser.wait(
      'document.querySelectorAll("[data-pi-sync-settings]").length === 1',
    );
    assert.equal(await count(page, "[data-pi-sync-settings]"), 1);
  } finally {
    await close(page);
  }
});

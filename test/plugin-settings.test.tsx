import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import { Stack, Text } from "@earendil-works/elanor-react";
import {
  BACKGROUND_CONTEXT as context,
  defineFacet,
  editor,
  type KeptFrom,
  method,
  obj,
  opt,
  plugin,
  str,
  Translations,
  viewer,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  type PageStandInsOptions,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import {
  Apps,
  ErrorLine,
  SettingsIcon,
  thingPage,
  type ThingSettingsProps,
  useAction,
} from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";

import { PluginSettingsApp } from "../plugin.ts";
import { PluginSettings } from "../plugin-settings.tsx";
import web from "../web.tsx";

const testPlugin = plugin("test.plugin-settings");
const testMessages = testPlugin.messages({
  en: {
    read: "Read test settings",
    edit: "Edit test settings",
    plain: "Read plain things",
    title: "Test settings",
  },
});
const SETTINGS_READ = ["value"] as const;

const TestSettingsKind = testPlugin.thing("settings", {
  version: 1,
  state: { value: str() },
  methods: {
    configure: method(obj({ value: str() }), obj({ value: str() })),
  },
  ticks: {
    read: {
      label: testMessages.message("read"),
      gives: ["value"] as const,
      atLeast: viewer,
    },
    edit: {
      label: testMessages.message("edit"),
      for: "people",
      gives: ["read", "configure"] as const,
      atLeast: editor,
    },
  },
  input: obj({ value: opt(str()) }),
});

const PlainKind = testPlugin.thing("plain", {
  version: 1,
  state: { value: str() },
  methods: {},
  ticks: {
    read: {
      label: testMessages.message("plain"),
      gives: ["value"] as const,
      atLeast: viewer,
    },
  },
  input: obj({ value: opt(str()) }),
});

function TestSettingsForm({
  held,
  kept,
  readOnly,
  route,
  thing,
}: ThingSettingsProps<typeof TestSettingsKind, typeof SETTINGS_READ>) {
  const edit = readOnly || kept !== null ? undefined : held.can.edit;
  const action = useAction(held);
  return (
    <Stack
      data-test-settings-form={thing}
      data-can-edit={edit === undefined ? "false" : "true"}
      data-kept-file={kept?.file ?? ""}
      data-read-only={readOnly ? "true" : "false"}
      data-route-segments={route.inner.length}
    >
      <Text>Test value: {held.data.value}</Text>
      <button
        type="button"
        data-test-save={thing}
        disabled={edit === undefined}
        onClick={() => {
          if (edit !== undefined) {
            action.run((ctx) => edit.configure({ value: "after" }, ctx));
          }
        }}
      >
        Save test value
      </button>
      <ErrorLine text={action.error} />
    </Stack>
  );
}

const testWeb = defineFacet((_host, self) => {
  thingPage(self, TestSettingsKind, {
    title: testMessages.message("title"),
    icon: SettingsIcon,
    views: [],
    settings: { component: TestSettingsForm, read: SETTINGS_READ },
  });
  self.contribute(Translations, testMessages.translations);
});

type Tree = NonNullable<PageStandInsOptions["tree"]>;
type Things = NonNullable<Tree["things"]>;
type Value = ReturnType<typeof standInValue<string>>;
type Configure = (value: string, current: Value) => Promise<{ value: string }>;

const pi = ids.workspace("pi");
const child = ids.workspace("child");
const rootSettings = ids.thing("root-settings", TestSettingsKind);
const childSettings = ids.thing("child-settings", TestSettingsKind);
const readOnlySettings = ids.thing("read-only-settings", TestSettingsKind);
const keptSettings = ids.thing("kept-settings", TestSettingsKind);
const plain = ids.thing("plain", PlainKind);

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

function root(things: Things, children: readonly Tree[] = []): Tree {
  return {
    workspace: pi,
    kind: ids.kind("pi.things.pi"),
    name: "Root",
    role: "admin",
    things,
    children,
  };
}

function childPlace(things: Things): Tree {
  return {
    workspace: child,
    kind: SessionWorkspace.name,
    name: "Child",
    role: "editor",
    ticks: ["request", "move", "rename", "hide", "share"],
    things,
  };
}

async function opened(
  tree: Tree,
  values: ReadonlyMap<string, Value>,
  prepare?: (on: PageStandIns) => void,
  configure: Configure = async (value, current) => {
    current.set(value);
    return { value: current.value };
  },
): Promise<PageStandIns> {
  page = await pageStandIns(
    {
      builtIns: ["things", "transcript", "mentions", "preferences"],
      tree,
      kinds: [TestSettingsKind, PlainKind],
      workspaceKinds: [SessionWorkspace],
      facets: [
        { name: "andornaut.plugin-settings", facet: web },
        { name: testPlugin.name, facet: testWeb },
      ],
      serve: [
        standIn(TestSettingsKind, ({ self, thing }) => {
          const current = values.get(thing);
          if (current === undefined) {
            throw new Error(`No value for ${thing}`);
          }
          return {
            value: () => current.watch(self),
            configure: async ({ value }: { value: string }) =>
              configure(value, current),
          };
        }),
      ],
    },
    context,
  );
  prepare?.(page);
  page.render(<PluginSettings />);
  return page;
}

const forms = () => [
  ...document.querySelectorAll<HTMLElement>("[data-test-settings-form]"),
];
const form = (thing: string) =>
  document.querySelector<HTMLElement>(`[data-test-settings-form="${thing}"]`);
const section = (thing: string) =>
  document.querySelector<HTMLElement>(
    `[data-plugin-settings-thing="${thing}"]`,
  );
const save = (thing: string) =>
  document.querySelector<HTMLButtonElement>(`[data-test-save="${thing}"]`);
const emptyMessage =
  "No plugin settings are available in the workspaces you can access. A registered Settings part and an " +
  "accessible Settings thing are required.";

// DOM waitFor can stay pending when a stand-in removes the observed subtree, so poll with real timers.
async function waitForRemoval(thing: string, attempt = 0): Promise<void> {
  if (form(thing) === null) {
    return;
  }
  if (attempt === 40) {
    assert.equal(form(thing), null);
    return;
  }
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  await waitForRemoval(thing, attempt + 1);
}

it("registers a listed central app without a route of its own", () => {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof web.setup>[1];
  web.setup({} as Parameters<typeof web.setup>[0], self);
  const apps = contributions.find(([registry]) => registry === Apps)?.[1] as
    readonly { id: string; listed: boolean; route: unknown }[] | undefined;
  assert.equal(apps?.length, 1);
  assert.equal(apps?.[0]?.id, PluginSettingsApp);
  assert.equal(apps?.[0]?.listed, true);
  assert.equal(apps?.[0]?.route, undefined);
});

it("shows one empty state only after every workspace list is ready", async () => {
  const on = await opened(
    root([], [childPlace([])]),
    new Map<string, Value>(),
    (standing) => standing.frames.gate("pi.things.things-list"),
  );
  await waitFor(() => assert.notEqual(on.frames.held().length, 0));
  assert.equal(on.screen.queryAllByText(emptyMessage).length, 0);
  on.frames.release();
  await on.screen.findByText(emptyMessage);
  assert.equal(on.screen.getAllByText(emptyMessage).length, 1);
  assert.equal(
    document.querySelector("[data-plugin-settings-empty]")?.textContent,
    emptyMessage,
  );
  assert.notEqual(document.querySelector("[data-plugin-settings-intro]"), null);
  assert.equal(forms().length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows the empty state for an admitted inert thing-only viewer", async () => {
  const on = await opened(
    {
      workspace: pi,
      kind: ids.kind("pi.things.pi"),
      name: "Root",
      ticks: "inert",
      things: [
        {
          thing: rootSettings,
          kind: TestSettingsKind.name,
          name: "Root settings",
          ticks: ["read"],
        },
      ],
    },
    new Map([[rootSettings, standInValue<string>("root")]]),
  );
  await on.screen.findByText(emptyMessage);
  assert.equal(on.screen.getAllByText(emptyMessage).length, 1);
  assert.equal(form(rootSettings), null);
  assert.deepEqual(on.errors, []);
});

it("does not show an empty state when places are unavailable", async () => {
  const on = await opened(
    { ...root([]), ticks: "none" as const },
    new Map<string, Value>(),
  );
  await on.screen.findByText("Not available");
  assert.equal(on.screen.queryAllByText(emptyMessage).length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows each Settings thing once at its home workspace and ignores kinds without Settings", async () => {
  const on = await opened(
    root(
      [
        {
          thing: rootSettings,
          kind: TestSettingsKind.name,
          name: "Root settings",
          ticks: ["read", "edit"],
        },
        { thing: plain, kind: PlainKind.name, name: "Plain", ticks: ["read"] },
      ],
      [
        childPlace([
          {
            thing: childSettings,
            kind: TestSettingsKind.name,
            name: "Child settings",
            ticks: ["read", "edit"],
          },
        ]),
      ],
    ),
    new Map([
      [rootSettings, standInValue<string>("root")],
      [childSettings, standInValue<string>("child")],
    ]),
  );
  assert.equal(forms().length, 0, "forms wait for their registry and holds");
  await waitFor(() => assert.equal(forms().length, 2));
  assert.equal(on.screen.queryAllByText(emptyMessage).length, 0);
  assert.equal(form(rootSettings)?.textContent?.includes("root"), true);
  assert.equal(form(childSettings)?.textContent?.includes("child"), true);
  assert.equal(section(plain), null);
  assert.equal(
    document.querySelectorAll(`[data-plugin-settings-thing="${rootSettings}"]`)
      .length,
    1,
    "the root thing is not repeated as an inherited child row",
  );
  const placeHeading = await on.screen.findByText("Root / Child");
  assert.equal(placeHeading.tagName, "H2");
  for (const thing of [rootSettings, childSettings]) {
    assert.equal(
      section(thing)?.querySelector("[data-plugin-settings-thing-name]")
        ?.tagName,
      "H3",
    );
  }
  assert.deepEqual(on.errors, []);
});

it("renders matching Settings titles once and preserves distinct thing names", async () => {
  const matching = ids.thing("matching-settings", TestSettingsKind);
  const distinct = ids.thing("distinct-settings", TestSettingsKind);
  const on = await opened(
    root([
      {
        thing: matching,
        kind: TestSettingsKind.name,
        name: "Test settings",
        ticks: ["read", "edit"],
      },
      {
        thing: distinct,
        kind: TestSettingsKind.name,
        name: "Other settings",
        ticks: ["read", "edit"],
      },
    ]),
    new Map([
      [matching, standInValue<string>("matching")],
      [distinct, standInValue<string>("distinct")],
    ]),
  );
  await waitFor(() => assert.equal(forms().length, 2));
  const matchingTitle = await on.screen.findByText("Test settings");
  const distinctTitle = await on.screen.findByText(
    "Test settings — Other settings",
  );
  assert.equal(matchingTitle.tagName, "H3");
  assert.equal(distinctTitle.tagName, "H3");
  assert.equal(on.screen.queryByText("Test settings — Test settings"), null);
  assert.deepEqual(on.errors, []);
});

it("reuses the registered form's held value and write path", async () => {
  const current = standInValue<string>("before");
  const on = await opened(
    root([
      {
        thing: rootSettings,
        kind: TestSettingsKind.name,
        name: "Root settings",
        ticks: ["read", "edit"],
      },
    ]),
    new Map([[rootSettings, current]]),
  );
  await waitFor(() =>
    assert.equal(form(rootSettings)?.textContent?.includes("before"), true),
  );
  await on.user.click(save(rootSettings)!);
  await waitFor(() => assert.equal(current.value, "after"));
  await waitFor(() =>
    assert.equal(form(rootSettings)?.textContent?.includes("after"), true),
  );
  assert.deepEqual(
    on.log.calls
      .filter(({ method }) => method === "configure")
      .map(({ args }) => args),
    [{ value: "after" }],
  );
  assert.deepEqual(on.errors, []);
});

it("shows a registered form's validation failure without writing", async () => {
  const current = standInValue<string>("before");
  const on = await opened(
    root([
      {
        thing: rootSettings,
        kind: TestSettingsKind.name,
        name: "Root settings",
        ticks: ["read", "edit"],
      },
    ]),
    new Map([[rootSettings, current]]),
    undefined,
    async () => {
      throw new Error("Value rejected");
    },
  );
  await waitFor(() =>
    assert.equal(form(rootSettings)?.textContent?.includes("before"), true),
  );
  await on.user.click(save(rootSettings)!);
  await on.screen.findByText("Value rejected");
  assert.equal(current.value, "before");
  assert.deepEqual(on.errors, []);
});

it("preserves permission, kept-file and route state", async () => {
  const kept: KeptFrom = {
    keeper: testPlugin.name,
    layer: "pi",
    file: "pi.json",
  };
  const on = await opened(
    root([
      {
        thing: readOnlySettings,
        kind: TestSettingsKind.name,
        name: "Read only",
        ticks: ["read"],
      },
      {
        thing: keptSettings,
        kind: TestSettingsKind.name,
        name: "Kept",
        ticks: ["read", "edit"],
        kept,
      },
    ]),
    new Map([
      [readOnlySettings, standInValue<string>("read")],
      [keptSettings, standInValue<string>("kept")],
    ]),
  );
  await waitFor(() => assert.equal(forms().length, 2));
  for (const thing of [readOnlySettings, keptSettings]) {
    assert.equal(form(thing)?.dataset.canEdit, "false");
    assert.equal(form(thing)?.dataset.readOnly, "false");
    assert.equal(form(thing)?.dataset.routeSegments, "0");
    assert.equal(save(thing)?.disabled, true);
  }
  assert.equal(form(keptSettings)?.dataset.keptFile, "pi.json");
  assert.deepEqual(on.errors, []);
});

it("omits a thing when its read tick is revoked", async () => {
  const on = await opened(
    root([
      {
        thing: rootSettings,
        kind: TestSettingsKind.name,
        name: "Root settings",
        ticks: ["read", "edit"],
      },
    ]),
    new Map([[rootSettings, standInValue<string>("root")]]),
  );
  await waitFor(() => assert.notEqual(form(rootSettings), null));
  on.behavior.setTicks(rootSettings, []);
  await waitForRemoval(rootSettings);
  assert.equal(section(rootSettings), null);
  assert.deepEqual(on.errors, []);
});

it("shows a registered form's hold failure", async () => {
  const on = await opened(
    root([
      {
        thing: rootSettings,
        kind: TestSettingsKind.name,
        name: "Root settings",
        ticks: ["read", "edit"],
      },
    ]),
    new Map([[rootSettings, standInValue<string>("root")]]),
    (standing) =>
      standing.behavior.failHolds(TestSettingsKind.contract, "read failed"),
  );
  await on.screen.findByText("read failed");
  assert.equal(form(rootSettings), null);
  assert.deepEqual(on.errors, []);
});

it("omits places where the person has no access", async () => {
  const inaccessible = {
    ...childPlace([
      {
        thing: childSettings,
        kind: TestSettingsKind.name,
        name: "Child settings",
        ticks: ["read", "edit"],
      },
    ]),
    ticks: "none" as const,
  };
  const on = await opened(
    root(
      [
        {
          thing: rootSettings,
          kind: TestSettingsKind.name,
          name: "Root settings",
          ticks: ["read", "edit"],
        },
      ],
      [inaccessible],
    ),
    new Map([
      [rootSettings, standInValue<string>("root")],
      [childSettings, standInValue<string>("child")],
    ]),
  );
  await waitFor(() => assert.notEqual(form(rootSettings), null));
  assert.equal(form(childSettings), null);
  assert.equal(forms().length, 1);
  assert.deepEqual(on.errors, []);
});

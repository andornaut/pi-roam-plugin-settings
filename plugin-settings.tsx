// The central Plugin settings app. It finds each Settings thing where it lives and delegates to ThingPart, the
// same public renderer Pi Roam's own Settings face uses, so the registered form keeps its hold, access, kept-file and
// route behavior.
import { Heading, Stack } from "@earendil-works/elanor-react";
import {
  NO_KIND,
  PI_WORKSPACE,
  type RolePlaceRow,
  type ThingListRow,
  ThingsList,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  NotAvailable,
  RowNote,
  ThingPart,
  useHeldEach,
  useMessages,
  useMessageText,
  useRegistry,
  useRolePlaces,
  useThings,
} from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";

import { messages } from "./messages.ts";

const LIST = ["list"] as const;

export function PluginSettings() {
  const places = useRolePlaces(PI_WORKSPACE, {});
  const { t } = useMessages(messages);
  const pages = useRegistry(ThingPages);
  // Aggregate the same public lists so the central empty state waits for every visible place.
  const lists = useHeldEach(
    ThingsList,
    places.kind === "ready"
      ? places.rows.map((place) => ({
          from: "here" as const,
          kind: NO_KIND,
          workspace: place.workspace,
        }))
      : [],
    LIST,
  );
  if (places.kind === "failed") {
    return <ErrorLine text={places.error} />;
  }
  if (places.kind === "unavailable") {
    return <NotAvailable />;
  }
  if (places.kind === "loading") {
    return null;
  }
  const empty =
    pages !== undefined &&
    lists.length === places.rows.length &&
    lists.every(
      (hold) =>
        hold.kind === "ready" &&
        hold.held.data.list.rows.every(
          (row) => pages.get(row.kind)?.value?.settings === undefined,
        ),
    );
  return (
    <Stack gap="large" data-plugin-settings="">
      <RowNote data={{ "data-plugin-settings-intro": "" }}>
        {t("intro")}
      </RowNote>
      {empty ? (
        <RowNote data={{ "data-plugin-settings-empty": "" }}>
          {t("empty")}
        </RowNote>
      ) : null}
      {places.rows.map((place) => (
        <PlaceSettings key={place.workspace} place={place} />
      ))}
    </Stack>
  );
}

/** The Settings things living at one workspace; inherited rows are left to their home workspace. */
function PlaceSettings({ place }: { readonly place: RolePlaceRow }) {
  const listed = useThings(place.workspace, { from: "here" });
  const pages = useRegistry(ThingPages);
  const text = useMessageText();
  if (listed.kind === "failed") {
    return <ErrorLine text={listed.error} />;
  }
  if (listed.kind === "unavailable") {
    return <NotAvailable />;
  }
  if (listed.kind === "loading" || pages === undefined) {
    return null;
  }
  const settings = listed.rows.flatMap((row) => {
    const page = pages.get(row.kind)?.value;
    if (page?.settings === undefined) {
      return [];
    }
    const title = page.title === undefined ? row.kind : text(page.title);
    return [{ row, title }];
  });
  if (settings.length === 0) {
    return null;
  }
  const placeName =
    place.path.map((part) => part.name).join(" / ") || place.name;
  return (
    <Stack gap="small" data-plugin-settings-place={place.workspace}>
      <Heading level={2} size={4} data-plugin-settings-place-name="">
        {placeName}
      </Heading>
      {settings.map(({ row, title }) => (
        <SettingsThing
          key={row.thing}
          row={row}
          title={title}
          workspace={place.workspace}
        />
      ))}
    </Stack>
  );
}

function SettingsThing({
  row,
  title,
  workspace,
}: {
  readonly row: ThingListRow;
  readonly title: string;
  readonly workspace: WorkspaceId;
}) {
  return (
    <Stack
      gap="small"
      data-plugin-settings-kind={row.kind}
      data-plugin-settings-thing={row.thing}
    >
      <Heading level={3} size={5} data-plugin-settings-thing-name="">
        {title === row.name ? title : `${title} — ${row.name}`}
      </Heading>
      <ThingPart
        part="Settings"
        readOnly={row.from !== null}
        thing={row.thing}
        workspace={workspace}
      />
    </Stack>
  );
}

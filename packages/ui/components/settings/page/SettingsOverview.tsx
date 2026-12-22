"use client";

import Link from "next/link";
import { useApi } from "../../../lib/useApi";
import { isTabbedCategory, pageOf, tabForSettingKey } from "../../../lib/settingsCategories";
import type { SettingsDescription, SetupCheckId, SetupResponse } from "../../../lib/types";
import { Badge, Button, Card, Empty, ErrorNote, Loading, formatRelative } from "../../ui";
import styles from "../settings.module.css";
import { settingLabel } from "../settings-page-model";
import type { SettingsPageView } from "./types";

const CHECK_LABEL: Readonly<Record<SetupCheckId, string>> = {
  roots: "Library folders",
  provider: "Download client",
  site: "Sites to search",
  library: "Local library scan",
  lookups: "Online lookups",
};

/** These two checks inform the wizard; neither blocks a working pipeline. */
const OPTIONAL_CHECKS: ReadonlySet<SetupCheckId> = new Set(["lookups", "library"]);

const SCOPE_LABEL: Readonly<Record<SettingsDescription["scope"], string>> = {
  shared: "Shared",
  music: "Music",
  movie: "Movies",
  tv: "TV",
};

function CheckAction({
  id,
  open,
}: {
  id: SetupCheckId;
  open: SettingsPageView["openLocation"];
}) {
  if (id === "roots") {
    return <Link className="button small ghost" href="/setup">Open setup</Link>;
  }
  if (id === "library") {
    return <Link className="button small ghost" href="/library">Open Library</Link>;
  }
  if (id === "provider") {
    return (
      <Button small variant="ghost" onClick={() => open("shared", "downloads", "clients")}>
        Open download clients
      </Button>
    );
  }
  if (id === "site") {
    return (
      <Button small variant="ghost" onClick={() => open("shared", "providers", "indexers")}>
        Open sites
      </Button>
    );
  }
  return (
    <Button small variant="ghost" onClick={() => open("shared", "providers", "metadata")}>
      Open online lookups
    </Button>
  );
}

/**
 * The first page a person lands on: what the install still needs, what changed
 * from the defaults, and where each settings page lives. It only links and
 * opens pages; it never edits a value, so it cannot become a second editor.
 */
export function SettingsOverview({
  view,
  changedSettings,
}: {
  view: SettingsPageView;
  changedSettings: readonly SettingsDescription[];
}) {
  const setup = useApi<SetupResponse>("/api/setup");
  const recent = changedSettings.slice(0, 6);
  const otherPages = view.pages.filter((page) => page.kind !== "overview");
  const ready = setup.data?.ready === true;

  return (
    <>
      <Card
        title="Finish setup"
        subtitle="What still needs a hand before the pipeline runs end to end."
        actions={
          <div className="row">
            <Button small variant="ghost" onClick={setup.reload} disabled={setup.loading}>
              Refresh checks
            </Button>
            <Link className="button small" href="/setup">Setup wizard</Link>
          </div>
        }
      >
        {setup.loading && setup.data === null && <Loading label="Checking setup" />}
        {setup.error !== null && <ErrorNote>{setup.error}</ErrorNote>}
        {setup.data !== null && (
          <div className="stack">
            {ready ? (
              <p className="small muted" style={{ margin: 0 }}>
                Everything the pipeline needs is configured. The optional checks can wait.
              </p>
            ) : null}
            <ul className={styles.overviewList} role="list">
              {setup.data.checks.map((check) => (
                <li className={styles.overviewRow} key={check.id}>
                  <div className={styles.overviewMain}>
                    <div className={styles.overviewHead}>
                      <span className={styles.overviewTitle}>{CHECK_LABEL[check.id]}</span>
                      <Badge
                        tone={
                          check.ok
                            ? "ready"
                            : OPTIONAL_CHECKS.has(check.id)
                              ? "neutral"
                              : "deferred"
                        }
                      >
                        {check.ok
                          ? "Ready"
                          : OPTIONAL_CHECKS.has(check.id)
                            ? "Optional"
                            : "Needs attention"}
                      </Badge>
                    </div>
                    <p className="small muted" style={{ margin: 0 }}>
                      {check.detail}
                    </p>
                  </div>
                  <CheckAction id={check.id} open={view.openLocation} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <Card
        title="Recently changed"
        subtitle="Settings that differ from their defaults, newest first."
        actions={
          changedSettings.length > 0 ? (
            <span className="small muted">
              {changedSettings.length} override{changedSettings.length === 1 ? "" : "s"}
            </span>
          ) : undefined
        }
      >
        {recent.length === 0 ? (
          <Empty title="No changes yet">
            Every setting is on its default. Change one and it will be listed here.
          </Empty>
        ) : (
          <ul className={styles.overviewList} role="list">
            {recent.map((setting) => {
              const page = pageOf(setting.scope, setting.group);
              const tab = isTabbedCategory(page)
                ? (tabForSettingKey(page, setting.key) ?? undefined)
                : undefined;
              return (
                <li className={styles.overviewRow} key={setting.key}>
                  <div className={styles.overviewMain}>
                    <div className={styles.overviewHead}>
                      <span className={styles.overviewTitle}>{settingLabel(setting)}</span>
                      <Badge tone="neutral">{SCOPE_LABEL[setting.scope]}</Badge>
                      {setting.updatedAt !== null && (
                        <span className="small faint">
                          changed {formatRelative(setting.updatedAt)}
                        </span>
                      )}
                    </div>
                    <code className="small faint">{setting.key}</code>
                  </div>
                  <Button
                    small
                    variant="ghost"
                    ariaLabel={`Open ${settingLabel(setting)}`}
                    onClick={() => view.openLocation(setting.scope, page, tab, setting.key)}
                  >
                    Open
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="Where things are" subtitle="What each settings page owns.">
        <ul className={styles.overviewList} role="list">
          {otherPages.map((page) => (
            <li className={styles.overviewRow} key={page.id}>
              <div className={styles.overviewMain}>
                <span className={styles.overviewTitle}>{page.title}</span>
                <p className="small muted" style={{ margin: 0 }}>
                  {page.subtitle}
                </p>
              </div>
              <Button
                small
                variant="ghost"
                onClick={() => view.openLocation(view.activeTab, page.id)}
              >
                Open {page.title}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

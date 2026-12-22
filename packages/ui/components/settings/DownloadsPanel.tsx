"use client";

import Link from "next/link";
import { useState, type SubmitEvent, type ReactNode } from "react";
import { apiJson, errorText } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import type { ProvidersResponse, SettingsDescription } from "../../lib/types";
import { Providers } from "../Providers";
import { DownloadFoldersCard } from "./DownloadFoldersCard";
import { ScheduledTasksPanel, type JobSettingBinding } from "./ScheduledTasksPanel";
import { groupSubtitle, groupTitle } from "./settings-page-model";
import {
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
  ViewSwitcher,
} from "../ui";
import {
  qbitTargets,
  queueTargetLabel,
  type IntegrationsPayload,
} from "../downloads/clientTargets";
import { categoryOf, tabsFor } from "../../lib/settingsCategories";

interface CategoriesPayload {
  categories: string[];
  details?: { name: string; path: string | null }[];
}

/**
 * Downloads is one Settings object with two peer views: the clients that
 * receive grabs, and the policy that decides when a grab is given up on.
 */
export function DownloadsPanel({
  activeTab,
  onTabChange,
  rows,
  renderSetting,
  jobSetting,
}: {
  activeTab: string;
  onTabChange: (tab: string) => void;
  rows: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
  jobSetting?: (setting: SettingsDescription) => JobSettingBinding;
}) {
  const tabs = tabsFor("downloads");
  const rowsFor = (tabId: string): SettingsDescription[] => {
    const groups = tabs.find((tab) => tab.id === tabId)?.groups ?? [];
    return rows.filter((setting) => groups.includes(categoryOf(setting.scope, setting.group)));
  };
  const providers = useApi<ProvidersResponse>("/api/providers?kind=download-client");
  const integrations = useApi<IntegrationsPayload>("/api/integrations");

  const targets = qbitTargets(providers.data?.providers ?? [], integrations.data?.instances ?? []);
  const [selectedId, setSelectedId] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const selected = targets.find(({ id }) => id === selectedId) ?? targets[0] ?? null;
  const categoriesPath =
    selected === null ? null : `/api/qbit/${encodeURIComponent(selected.id)}/categories`;
  const categories = useApi<CategoriesPayload>(categoriesPath);

  async function createCategory(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const name = newCategory.trim();
    if (categoriesPath === null || name === "" || busy) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const result = await apiJson<{ name: string; created: boolean; path?: string | null }>(
        categoriesPath,
        "POST",
        { name },
      );
      setNotice(
        result.created
          ? `Created ${result.name}${result.path === null || result.path === undefined ? "" : ` at ${result.path}`}.`
          : `${result.name} already exists.`,
      );
      setNewCategory("");
      categories.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <ViewSwitcher label="Download settings">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`tab${activeTab === tab.id ? " active" : ""}`}
            aria-pressed={activeTab === tab.id}
            onClick={() => onTabChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </ViewSwitcher>

      {activeTab === "clients" ? (
        <>
          <section id="configure-clients" className="stack" aria-label="Configure download clients">
            <Providers kind="download-client" />
          </section>

          <DownloadFoldersCard providers={providers.data?.providers ?? []} />

          {selected !== null && (
            <Card
              title="Categories"
              subtitle={selected.name}
              actions={
                <div className="row">
                  <label className="visually-hidden" htmlFor="client-category-target">
                    qBittorrent client
                  </label>
                  <select
                    id="client-category-target"
                    className="input input-inline"
                    value={selected.id}
                    disabled={busy}
                    onChange={(event) => {
                      setSelectedId(event.target.value);
                      setNewCategory("");
                      setNotice(null);
                      setError(null);
                    }}
                  >
                    {targets.map((target) => (
                      <option key={target.id} value={target.id}>
                        {queueTargetLabel(target)}
                      </option>
                    ))}
                  </select>
                  <Button small onClick={categories.reload} disabled={categories.loading}>Refresh</Button>
                </div>
              }
            >
              {categories.loading && categories.data === null && <Loading label="Loading categories" />}
              {categories.error !== null && <ErrorNote>{categories.error}</ErrorNote>}
              {categories.data !== null && (
                categories.data.categories.length === 0 ? (
                  <p className="small muted">No categories yet. Create one below, then grabs can be filed under it.</p>
                ) : (
                  <div className="chip-row chip-strip" role="list" aria-label="Categories">
                    {categories.data.categories.map((category) => (
                      <span className="chip" role="listitem" key={category}>{category}</span>
                    ))}
                  </div>
                )
              )}
              <form className="stack" style={{ marginTop: 12 }} onSubmit={(event) => void createCategory(event)}>
                <div className="toolbar">
                  <Field label="New category">
                    <input
                      className="input"
                      type="text"
                      value={newCategory}
                      placeholder="freebootarr"
                      onChange={(event) => setNewCategory(event.target.value)}
                    />
                  </Field>
                  <Button type="submit" disabled={busy || newCategory.trim() === ""}>
                    {busy ? "Creating…" : "Create category"}
                  </Button>
                </div>
                {notice !== null && <div className="small muted" role="status">{notice}</div>}
                {error !== null && <ErrorNote>{error}</ErrorNote>}
              </form>
            </Card>
          )}

          {targets.some(({ legacy }) => legacy) && (
            <p className="small muted">
              Legacy integrations can still be inspected in{" "}
              <Link href="/downloads?view=clients">Activity → Downloads → In client</Link>, but
              are not eligible for new grabs. To use one for downloads,{" "}
              <Link href="#configure-clients">add it as a download client</Link> above.
            </p>
          )}
        </>
      ) : activeTab === "schedule" ? (
        <Card
          title={groupTitle("jobs", "shared")}
          subtitle={groupSubtitle("jobs", "shared")}
        >
          {jobSetting === undefined ? (
            <Empty title="No scheduled tasks" />
          ) : (
            <ScheduledTasksPanel
              settings={rowsFor("schedule")}
              renderSetting={renderSetting}
              jobSetting={jobSetting}
            />
          )}
        </Card>
      ) : activeTab === "import" ? (
        <Card
          title={groupTitle("import", "shared")}
          subtitle={groupSubtitle("import", "shared")}
        >
          {rowsFor("import").length === 0 ? (
            <Empty title="No import settings" />
          ) : (
            rowsFor("import").map((setting) => renderSetting(setting))
          )}
        </Card>
      ) : (
        <Card
          title="Download policy"
          subtitle="When a download is given up on, and how many attempts to make."
        >
          {rowsFor("policy").length === 0 ? (
            <Empty title="No download settings" />
          ) : (
            rowsFor("policy").map((setting) => renderSetting(setting))
          )}
        </Card>
      )}
    </div>
  );
}

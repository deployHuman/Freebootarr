"use client";

import { Shell } from "../../components/Shell";
import { PluginAnalysisCard } from "../../components/plugins/page/PluginAnalysisViews";
import { PluginHostCard } from "../../components/plugins/page/PluginHostCard";
import { PluginInstalledCard } from "../../components/plugins/page/PluginInstalledCard";
import { PluginReferenceCard } from "../../components/plugins/page/PluginReferenceCard";
import { PluginUploadCard } from "../../components/plugins/page/PluginUploadCard";
import { usePluginActions } from "../../components/plugins/page/usePluginActions";
import { usePluginHostActions } from "../../components/plugins/page/usePluginHostActions";
import { usePluginsData } from "../../components/plugins/page/usePluginsData";
import { ErrorNote, PageIntro } from "../../components/ui";

export default function PluginsPage() {
  const { plugins, hostStatus, discovered, valid, active, hostStatuses, hostRows, ready } =
    usePluginsData();
  const actions = usePluginActions(plugins.reload);
  const hostActions = usePluginHostActions(() => {
    plugins.reload();
    hostStatus.reload();
  });

  return (
    <Shell title="Plugins" subtitle="Extra capabilities you add, and what each may do">
      <PageIntro>
        A plugin can change what gets preferred, found, scored or fetched. It
        cannot change what gets recorded, so every decision stays explainable.
      </PageIntro>

      {plugins.error !== null && <ErrorNote>{plugins.error}</ErrorNote>}

      <PluginInstalledCard
        plugins={plugins}
        discovered={discovered}
        active={active}
        valid={valid}
        actions={actions}
      />

      <PluginUploadCard onUploaded={plugins.reload} />

      <PluginHostCard
        hostStatus={hostStatus}
        hostStatuses={hostStatuses}
        hostRows={hostRows}
        ready={ready}
        hostActions={hostActions}
      />

      {discovered
        .filter((plugin) => plugin.manifest !== null)
        .map((plugin) => (
          <PluginAnalysisCard key={plugin.folder} plugin={plugin} />
        ))}

      <PluginReferenceCard />
    </Shell>
  );
}

"use client";

import { DiscoveryCard } from "./DiscoveryCard";
import type { SetupWizardState } from "./wizard-state";

export function DiscoverStep({ state }: { state: SetupWizardState }) {
  const { stage, setRootWarnings, refreshSettings, setFolderPane, navigate, setScanBusy } = state;
  return (
    <div hidden={stage !== "discover"}>
      <DiscoveryCard
        onRootsApplied={() => {
          setRootWarnings([]);
          refreshSettings();
        }}
        onOpenFolders={() => {
          setFolderPane("network");
          navigate("folders");
        }}
        onScanningChange={setScanBusy}
      />
    </div>
  );
}

"use client";

import { Providers } from "../Providers";
import { DownloadFoldersCard } from "../settings/DownloadFoldersCard";
import type { SetupWizardState } from "./wizard-state";

export function ClientStep({ state }: { state: SetupWizardState }) {
  const { stage, providers } = state;
  return (
    <div hidden={stage !== "client"} className="setup-providers">
      <Providers kind="download-client" inSetup />
      <DownloadFoldersCard providers={providers.data?.providers ?? []} inSetup />
    </div>
  );
}

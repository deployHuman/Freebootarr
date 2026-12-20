"use client";

import { ExternalLookups } from "../settings/ExternalLookups";
import type { SetupWizardState } from "./wizard-state";

export function LookupsStep({ state }: { state: SetupWizardState }) {
  const { stage, refreshSettings, navigate } = state;
  return (
    <div hidden={stage !== "lookups"} className="setup-lookups">
      <ExternalLookups onSaved={refreshSettings} onNext={() => navigate("folders")} />
    </div>
  );
}

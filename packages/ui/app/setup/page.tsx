"use client";

import { AuthGate } from "../../components/AuthGate";
import { SetupWizard } from "../../components/setup/SetupWizard";
import type { SetupResponse } from "../../lib/types";
import { useApi } from "../../lib/useApi";

export default function SetupPage() {
  const setup = useApi<SetupResponse>("/api/setup");
  return (
    <AuthGate>
      <SetupWizard setup={setup} />
    </AuthGate>
  );
}

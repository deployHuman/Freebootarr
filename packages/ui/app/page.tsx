"use client";

import { useEffect, useState } from "react";
import { useApi } from "../lib/useApi";
import type { SetupResponse } from "../lib/types";
import { AuthGate } from "../components/AuthGate";
import { LibraryWorkspace } from "../components/library/LibraryWorkspace";
import { SetupWizard } from "../components/setup/SetupWizard";
import { Loading } from "../components/ui";
import { Dashboard } from "./dashboard/page";

/**
 * The start page: the setup wizard until the install is finished, the library
 * after that.
 *
 * A dashboard answers a question about the engine. A library answers "what do I
 * have, and what should happen next", which is the common first question, so it
 * owns `/`. `?view=dashboard` stays as the escape hatch the wizard's own link
 * uses, and the System group keeps the dashboard one click away.
 */
export default function HomePage() {
  const setup = useApi<SetupResponse>("/api/setup");
  const [view, setView] = useState<"setup" | "library" | "dashboard" | null>(null);

  useEffect(() => {
    if (view !== null || setup.data === null) return;
    const openDashboard = new URLSearchParams(window.location.search).get("view") === "dashboard";
    // Decide only on entry. Saving a folder must not switch away from an open wizard.
    setView(openDashboard ? "dashboard" : setup.data.firstRun ? "setup" : "library");
  }, [setup.data, view]);

  if (view === "setup") {
    return (
      <AuthGate>
        <SetupWizard setup={setup} onDashboard={() => setView("dashboard")} />
      </AuthGate>
    );
  }

  if (view === "dashboard") {
    return <Dashboard setup={setup} />;
  }

  if (view === "library" || setup.error !== null) {
    // A failed setup read cannot tell first run from a returning install; the
    // library reports its own failure in place instead of a dead start page.
    return <LibraryWorkspace />;
  }

  return (
    <AuthGate>
      <main className="setup-entry"><Loading label="Opening Freebootarr…" /></main>
    </AuthGate>
  );
}

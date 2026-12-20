"use client";

/**
 * The first-run flow shared by the fresh dashboard and the setup route.
 * Moving between steps never writes settings or changes the server's checks.
 */

import Link from "next/link";
import type { ApiState } from "../../lib/useApi";
import type { SetupResponse } from "../../lib/types";
import { SettingsImportCard } from "./SettingsImportCard";
import { BrandLockup } from "../Brand";
import { Button, ErrorNote } from "../ui";
import { STEPS } from "./wizard-model";
import { useSetupWizardState } from "./wizard-state";
import { StepNav } from "./wizard-step-nav";
import { TimezoneHint } from "./wizard-timezone-hint";
import { DiscoverStep } from "./wizard-discover-step";
import { LookupsStep } from "./wizard-lookups-step";
import { FoldersStep } from "./wizard-folders-step";
import { ClientStep } from "./wizard-client-step";
import { SitesStep } from "./wizard-sites-step";
import { ReviewStep } from "./wizard-review-step";

export function SetupWizard({
  setup,
  onDashboard,
}: {
  setup: ApiState<SetupResponse>;
  onDashboard?: () => void;
}) {
  const state = useSetupWizardState(setup);
  const {
    stage,
    visited,
    heading,
    foldersVisited,
    stepIndex,
    active,
    ready,
    resume,
    recommended,
    navigate,
    refreshSettings,
  } = state;
  const welcome = stage === "welcome";
  const review = stage === "review";

  function dashboardLink(label: string, variant: "primary" | "ghost") {
    if (onDashboard !== undefined) {
      return <Button variant={variant} onClick={onDashboard}>{label} <span aria-hidden="true">→</span></Button>;
    }
    return (
      <Link
        href={setup.data?.firstRun === false ? "/dashboard" : "/?view=dashboard"}
        className={`button ${variant}`}
        prefetch={false}
      >
        {label} <span aria-hidden="true">→</span>
      </Link>
    );
  }

  return (
    <div className="setup-flow">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="setup-topbar">
        <BrandLockup />
        <div className="setup-topbar-actions">
          {!welcome && <Button variant="ghost" onClick={() => navigate("welcome")}>Setup overview</Button>}
          {dashboardLink("Dashboard", "ghost")}
        </div>
      </header>

      <main className="setup-main" id="main-content" tabIndex={-1}>
        <header className="setup-hero" hidden={!welcome}>
          <div className="setup-hero-art" aria-hidden="true" />
          <div className="setup-hero-copy">
            <p className="setup-kicker">Installation setup</p>
            <h1 ref={welcome ? heading : undefined} tabIndex={-1}>
              Welcome to <span>Freebootarr.</span>
            </h1>
            <p>
              Find it, fetch it, file it. New music discovered, movies
              downloaded, TV sorted. One open service that tells you why.
            </p>
            <Button
              variant="primary"
              onClick={() => navigate(ready ? "review" : resume ? recommended?.id ?? "discover" : "discover")}
            >
              {ready ? "Review setup" : resume ? "Continue setup" : "Get started"}
              <span aria-hidden="true">→</span>
            </Button>
          </div>
        </header>

        {setup.error !== null && (
          <div className="setup-check-error">
            <ErrorNote>{setup.error}</ErrorNote>
            {!review && <Button onClick={setup.reload}>Refresh checks</Button>}
          </div>
        )}

        {welcome && <h2 className="setup-checklist-title">Your setup checklist</h2>}
        <StepNav state={state} />

        <div className="setup-import" hidden={!welcome}>
          <SettingsImportCard onApplied={refreshSettings} />
        </div>

        <TimezoneHint state={state} />

        <section className="setup-workspace" aria-labelledby="setup-stage-title" hidden={welcome}>
          <header className="setup-stage-heading">
            <p className="setup-kicker">
              {active === undefined ? "Setup review" : `Step ${stepIndex + 1} of ${STEPS.length}`}
            </p>
            <h1 id="setup-stage-title" ref={welcome ? undefined : heading} tabIndex={-1}>
              {active?.title ?? (ready ? "You’re ready to go." : "Review your setup")}
            </h1>
            <p>
              {active?.detail ?? (ready
                ? "Your folders, download client, and site are configured."
                : "Check what’s configured and return to anything that still needs attention.")}
            </p>
          </header>

          <div className="setup-stage-body">
            {visited.has("discover") && <DiscoverStep state={state} />}

            {visited.has("lookups") && <LookupsStep state={state} />}

            {foldersVisited && <FoldersStep state={state} />}

            {visited.has("client") && <ClientStep state={state} />}

            {visited.has("sites") && <SitesStep state={state} />}

            {review && <ReviewStep state={state} />}
          </div>

          <footer className="setup-stage-footer">
            <Button variant="ghost" onClick={() => navigate(review ? "sites" : STEPS[stepIndex - 1]?.id ?? "welcome")}>
              <span aria-hidden="true">←</span> Back
            </Button>
            {review ? (
              ready ? dashboardLink("Open dashboard", "primary") : recommended !== undefined && (
                <Button variant="primary" onClick={() => navigate(recommended.id)}>
                  Continue setup <span aria-hidden="true">→</span>
                </Button>
              )
            ) : (
              <Button variant="primary" onClick={() => navigate(STEPS[stepIndex + 1]?.id ?? "review")}>
                {stage === "sites" ? "Review setup" : "Continue"} <span aria-hidden="true">→</span>
              </Button>
            )}
          </footer>
        </section>
      </main>
    </div>
  );
}

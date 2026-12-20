"use client";

import { Button } from "../ui";
import { searchCountLine, STEPS } from "./wizard-model";
import type { SetupWizardState } from "./wizard-state";

export function ReviewStep({ state }: { state: SetupWizardState }) {
  const { setup, ready, search, navigate, checkOf } = state;
  return (
    <>
      <ul className="setup-review">
        {STEPS.filter((step) => step.check !== null).map((step) => {
          const check = checkOf(step.check);
          return (
            <li key={step.id}>
              <div>
                <strong>{step.label}</strong>
                <span className="setup-step-state" data-ok={check?.ok}>
                  {check === undefined ? "Not checked" : check.ok ? "Configured" : "Needs setup"}
                </span>
              </div>
              <Button small variant="ghost" onClick={() => navigate(step.id)}>
                Edit {step.label.toLowerCase()}
              </Button>
            </li>
          );
        })}
      </ul>
      {search !== null && (
        <p className="setup-hint" data-testid="setup-review-search">
          Search service: {searchCountLine(search)}. Informational; the Sites check above
          is the one that blocks ready.
        </p>
      )}
      {ready && setup.data?.checks.some((check) => check.id === "library" && !check.ok) && (
        <p className="setup-hint">An empty library is fine. It will fill as you import media.</p>
      )}
      {setup.data?.checks.some((check) => check.id === "lookups" && !check.ok) && (
        <p className="setup-hint">
          Online lookups are optional: the app works without them, and this check never
          blocks setup.
        </p>
      )}
      <Button small variant="ghost" onClick={setup.reload} disabled={setup.loading}>
        {setup.loading ? "Checking…" : "Refresh checks"}
      </Button>
    </>
  );
}

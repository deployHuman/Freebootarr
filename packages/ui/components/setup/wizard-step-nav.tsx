"use client";

import { STEPS } from "./wizard-model";
import type { SetupWizardState } from "./wizard-state";

export function StepNav({ state }: { state: SetupWizardState }) {
  const { stage, welcome, navigate, checkOf } = state;
  return (
    <nav aria-label="Setup steps" className={welcome ? "setup-track" : "setup-track setup-track-compact"}>
      <ol>
        {STEPS.map((step, index) => {
          const check = checkOf(step.check);
          return (
            <li key={step.id}>
              <button
                type="button"
                className="setup-step"
                aria-current={stage === step.id ? "step" : undefined}
                onClick={() => navigate(step.id)}
              >
                <span className="setup-step-number" aria-hidden="true">{index + 1}</span>
                <span className="setup-step-copy">
                  <span className="setup-step-label">{step.label}</span>
                  <span className="setup-step-state" data-check={check?.id} data-ok={check?.ok}>
                    {step.id === "discover" ? "Optional" : check === undefined ? null :
                      check.ok ? "Configured" : "Needs setup"}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

"use client";

import type { ReactNode } from "react";
import type { SettingsDescription, ValidationError } from "../../../lib/types";
import type { JobSettingBinding } from "../ScheduledTasksPanel";
import { SettingRow } from "../SettingRow";
import styles from "../settings.module.css";
import { clientProblem, errorFor, sameValue, settingLabel, type SettingDraft } from "../settings-page-model";
import { draftFor } from "./view-model";

export interface SettingRenderContext {
  readonly drafts: Record<string, SettingDraft>;
  readonly visibleKeys: ReadonlySet<string>;
  readonly busy: boolean;
  readonly errors: readonly ValidationError[];
  readonly onChange: (
    setting: SettingsDescription,
    value: unknown,
    text?: string,
    durationUnit?: string,
  ) => void;
  readonly onReset: (setting: SettingsDescription) => void;
  readonly onOpenRecovery: () => void;
}

function rowProps(context: SettingRenderContext, setting: SettingsDescription) {
  const draft = draftFor(context.drafts, setting);
  return {
    setting,
    draft: draft.value,
    text: draft.text,
    durationUnit: draft.durationUnit,
    busy: context.busy,
    serverError: errorFor(setting.key, context.errors),
    clientError: clientProblem(setting, draft.value, draft.text, draft.durationUnit),
    onChange: (value: unknown, nextText?: string, nextUnit?: string) =>
      context.onChange(setting, value, nextText, nextUnit),
    onReset: () => context.onReset(setting),
    onOpenRecovery: context.onOpenRecovery,
  };
}

export function renderSettingRow(
  context: SettingRenderContext,
  setting: SettingsDescription,
): ReactNode {
  return (
    <div className={styles.rowSlot} key={setting.key}>
      <SettingRow {...rowProps(context, setting)} />
    </div>
  );
}

export function renderSettingSlot(
  context: SettingRenderContext,
  setting: SettingsDescription,
): ReactNode {
  return (
    <div
      className={styles.rowSlot}
      key={setting.key}
      hidden={!context.visibleKeys.has(setting.key)}
    >
      <SettingRow {...rowProps(context, setting)} />
    </div>
  );
}

export function jobSettingBinding(
  context: SettingRenderContext,
  setting: SettingsDescription,
): JobSettingBinding {
  const draft = draftFor(context.drafts, setting);
  return {
    setting,
    label: settingLabel(setting),
    value: draft.value,
    text: draft.text,
    durationUnit: draft.durationUnit,
    error:
      clientProblem(setting, draft.value, draft.text, draft.durationUnit) ??
      errorFor(setting.key, context.errors),
    dirty: !sameValue(draft.value, setting.value),
    busy: context.busy,
    onChange: (value, nextText, nextUnit) =>
      context.onChange(setting, value, nextText, nextUnit),
    onReset: () => context.onReset(setting),
  };
}

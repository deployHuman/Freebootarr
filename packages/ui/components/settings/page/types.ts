import type { ReactNode } from "react";
import type { RadioLocaleSuggestion } from "../../../lib/radio";
import type { SettingsPageDef } from "../../../lib/settingsCategories";
import type { SettingsDescription, ValidationError } from "../../../lib/types";
import type { JobSettingBinding } from "../ScheduledTasksPanel";
import type { Scope, SettingDraft } from "../settings-page-model";
import type { OtherScopeMatch, RenderedGroup } from "./view-model";

/**
 * The derived rows and actions the Settings panels share. Built once by the
 * page controller so each panel takes one view object instead of a dozen
 * callback props.
 */
export interface SettingsPageView {
  readonly activeTab: Scope;
  readonly scopeLabel: string;
  readonly changedOnly: boolean;
  readonly changedCount: number;
  readonly query: string;
  readonly filtering: boolean;
  readonly inScope: readonly SettingsDescription[];
  readonly visible: readonly SettingsDescription[];
  readonly visibleKeys: ReadonlySet<string>;
  readonly invalid: ReadonlySet<string>;
  readonly pages: readonly SettingsPageDef[];
  readonly presentSections: readonly string[];
  readonly activeCategory: string | undefined;
  readonly activePageKind: SettingsPageDef["kind"] | undefined;
  readonly showingAccessOnly: boolean;
  readonly showingOverview: boolean;
  readonly showingRecovery: boolean;
  readonly showingEvents: boolean;
  readonly showingAudit: boolean;
  readonly showingTabbedCategory: boolean;
  readonly groups: readonly RenderedGroup[];
  readonly otherScopes: readonly OtherScopeMatch[];
  readonly drafts: Record<string, SettingDraft>;
  readonly errors: readonly ValidationError[];
  readonly busy: boolean;
  readonly radioLocale: RadioLocaleSuggestion;
  readonly radioStationsSetting: SettingsDescription | undefined;
  readonly radioLabelsSetting: SettingsDescription | undefined;
  readonly linkedQuery: string;
  readonly categoryTabs: Partial<Record<string, string>>;
  readonly draftFor: (setting: SettingsDescription) => SettingDraft;
  readonly selectedCategoryTab: (
    scope: Scope,
    category: string | undefined,
  ) => string | undefined;
  readonly change: (
    setting: SettingsDescription,
    value: unknown,
    text?: string,
    durationUnit?: string,
  ) => void;
  readonly reset: (setting: SettingsDescription) => void;
  readonly resetRadio: (rows: readonly SettingsDescription[]) => void;
  readonly openCategory: (scope: Scope, category: string) => void;
  readonly openLocation: (
    scope: Scope,
    category: string,
    tab?: string,
    settingKey?: string,
  ) => void;
  readonly setCategoryTab: (scope: Scope, category: string, tab: string) => void;
  readonly reloadHistory: () => void;
  readonly onSettingsSaved: (rows?: readonly SettingsDescription[]) => void;
  readonly renderSetting: (setting: SettingsDescription) => ReactNode;
  readonly renderSlot: (setting: SettingsDescription) => ReactNode;
  readonly jobSetting: (setting: SettingsDescription) => JobSettingBinding;
}

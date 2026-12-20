import type { EventClassId } from "./classes";
import {
  ACTION_LABEL,
  DECISION_EVENTS_HREF,
  EVENT_CLASS_ID,
  JOB_LABEL,
  MEDIA_TYPE,
  PROVIDER_KIND,
  ROUTE,
  SETTING_CATEGORY,
  SETTING_KEY,
  SETTING_PREFIX,
  SETTING_SCOPE,
  SETTING_TAB,
  SETTINGS_PANE,
} from "./constants";
import type { EventAction } from "./types";

export function wantedAction(mediaType: string | null): EventAction {
  const media =
    mediaType === MEDIA_TYPE.music ||
    mediaType === MEDIA_TYPE.movie ||
    mediaType === MEDIA_TYPE.tv
      ? mediaType
      : MEDIA_TYPE.all;
  return {
    href: `${ROUTE.discover}?view=wanted&media=${media}`,
    label: ACTION_LABEL.wantedList,
  };
}

export const DECISIONS_ACTION: EventAction = {
  href: DECISION_EVENTS_HREF,
  label: ACTION_LABEL.decisions,
};
export const SCORING_ACTION: EventAction = {
  href: settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.scoring, SETTING_KEY.minScore),
  label: ACTION_LABEL.scoreFloor,
};
export const RSS_ACTION: EventAction = {
  href: settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.jobs, SETTING_KEY.rssSyncInterval),
  label: ACTION_LABEL.rssSchedule,
};
export const LIBRARY_ACTION: EventAction = { href: ROUTE.library, label: ACTION_LABEL.library };
export const DOWNLOADS_ACTION: EventAction = {
  href: ROUTE.downloads,
  label: ACTION_LABEL.downloads,
};
export const SETTINGS_ACTION: EventAction = {
  href: ROUTE.settings,
  label: ACTION_LABEL.settings,
};
export const ACCESS_ACTION: EventAction = {
  href: settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.auth, null),
  label: ACTION_LABEL.access,
};
export const TOKENS_ACTION: EventAction = {
  href: settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.auth, null),
  label: ACTION_LABEL.apiTokens,
};
export const TASTE_ACTION: EventAction = { href: ROUTE.taste, label: ACTION_LABEL.taste };
export const PLUGINS_ACTION: EventAction = { href: ROUTE.plugins, label: ACTION_LABEL.plugins };
export const EVENTS_ACTION: EventAction = { href: ROUTE.events, label: ACTION_LABEL.events };
export const EVENT_LOG_ACTION: EventAction = {
  href: settingsHref(SETTING_SCOPE.shared, SETTINGS_PANE.events, null),
  label: ACTION_LABEL.eventLog,
};
export const NOTIFICATION_SETTINGS_ACTION: EventAction = {
  href: settingsHref(
    SETTING_SCOPE.shared,
    SETTING_CATEGORY.notifications,
    null,
  ),
  label: ACTION_LABEL.notificationSettings,
};

export function jobLabel(jobId: string | null): string {
  if (jobId === null) return "A job";
  return JOB_LABEL[jobId] ?? jobId;
}

function jobToken(jobId: string | null): string | null {
  if (jobId === null) return null;
  const token = jobId.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return token.length === 0 ? null : token;
}

export function scheduledTasksHref(jobId: string | null): string {
  const token = jobToken(jobId);
  return token === null
    ? settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.jobs, null)
    : settingsHref(
        SETTING_SCOPE.shared,
        SETTING_CATEGORY.jobs,
        `${SETTING_PREFIX.jobs}${token}_interval_seconds`,
      );
}

export function settingsHref(
  scope: string,
  category: string,
  key: string | null,
  tab?: string,
): string {
  const tabParam = tab === undefined ? "" : `&tab=${tab}`;
  const hash = key === null ? "" : `#setting-${key}`;
  return `${ROUTE.settings}?scope=${scope}&category=${category}${tabParam}${hash}`;
}

export function settingsHrefFor(key: string): string {
  if (key.startsWith(SETTING_PREFIX.jobs)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.jobs, key);
  }
  if (key.startsWith(SETTING_PREFIX.logs)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.logs, key);
  }
  if (key.startsWith(SETTING_PREFIX.notifications)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.notifications, key);
  }
  if (key.startsWith(SETTING_PREFIX.import)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.import, key);
  }
  if (key.startsWith(SETTING_PREFIX.indexers) || key.startsWith(SETTING_PREFIX.search)) {
    return settingsHref(
      SETTING_SCOPE.shared,
      SETTING_CATEGORY.providers,
      key,
      SETTING_TAB.indexers,
    );
  }
  if (key.startsWith(SETTING_PREFIX.mediaMusic)) {
    return settingsHref(SETTING_SCOPE.music, SETTING_CATEGORY.media, key);
  }
  if (key.startsWith(SETTING_PREFIX.mediaMovie)) {
    return settingsHref(SETTING_SCOPE.movie, SETTING_CATEGORY.media, key);
  }
  if (key.startsWith(SETTING_PREFIX.mediaTv)) {
    return settingsHref(SETTING_SCOPE.tv, SETTING_CATEGORY.media, key);
  }
  if (
    key === SETTING_KEY.genreTopN ||
    key === SETTING_KEY.preferredGenres ||
    key === SETTING_KEY.extraGenres ||
    key === SETTING_KEY.excludeGenres ||
    key.startsWith(SETTING_PREFIX.taste)
  ) {
    return settingsHref(SETTING_SCOPE.music, SETTING_CATEGORY.taste, key);
  }
  if (key.startsWith(SETTING_PREFIX.radio)) {
    return settingsHref(SETTING_SCOPE.music, SETTING_CATEGORY.radio, key);
  }
  if (key.startsWith(SETTING_KEY.weightPrefix)) {
    const scope =
      key === SETTING_KEY.weightChart || key === SETTING_KEY.weightRadio
        ? SETTING_SCOPE.music
        : SETTING_SCOPE.shared;
    return settingsHref(scope, SETTING_CATEGORY.scoring, key);
  }
  if (
    key === SETTING_KEY.minScore ||
    key === SETTING_KEY.lookbackDays ||
    key === SETTING_KEY.maxSubjects
  ) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.scoring, key);
  }
  if (key.startsWith(SETTING_PREFIX.auth)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.auth, key);
  }
  if (key === "discover.language" || key === "discover.tmdb_request_interval_ms") {
    return settingsHref(
      SETTING_SCOPE.shared,
      SETTING_CATEGORY.providers,
      key,
      SETTING_TAB.metadata,
    );
  }
  if (key.startsWith(SETTING_PREFIX.discover)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.discover, key);
  }
  if (key.startsWith(SETTING_PREFIX.integrations) || key.startsWith(SETTING_PREFIX.discovery)) {
    return settingsHref(
      SETTING_SCOPE.shared,
      SETTING_CATEGORY.providers,
      key,
      SETTING_TAB.servers,
    );
  }
  if (key.startsWith(SETTING_PREFIX.lookups)) {
    return settingsHref(
      SETTING_SCOPE.shared,
      SETTING_CATEGORY.providers,
      key,
      SETTING_TAB.metadata,
    );
  }
  if (key.startsWith(SETTING_PREFIX.general)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.general, key);
  }
  if (key.startsWith(SETTING_PREFIX.downloads)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.downloads, key, SETTING_TAB.policy);
  }
  if (key.startsWith(SETTING_PREFIX.plugins)) {
    return settingsHref(SETTING_SCOPE.shared, SETTING_CATEGORY.plugins, key);
  }
  return ROUTE.settings;
}

export function providerAction(kind: string | null): EventAction {
  return kind === PROVIDER_KIND.downloadClient
    ? {
        href: settingsHref(
          SETTING_SCOPE.shared,
          SETTING_CATEGORY.downloads,
          null,
          SETTING_TAB.clients,
        ),
        label: ACTION_LABEL.clients,
      }
    : {
        href: settingsHref(
          SETTING_SCOPE.shared,
          SETTING_CATEGORY.providers,
          null,
          SETTING_TAB.indexers,
        ),
        label: ACTION_LABEL.sites,
      };
}

export function classFallbackActions(
  classId: EventClassId,
  mediaType: string | null,
  jobId: string | null,
): EventAction[] {
  switch (classId) {
    case EVENT_CLASS_ID.decisions:
      return [DECISIONS_ACTION, wantedAction(mediaType), SCORING_ACTION];
    case EVENT_CLASS_ID.wanted:
      return [wantedAction(mediaType), RSS_ACTION];
    case EVENT_CLASS_ID.jobs:
      return [{ href: scheduledTasksHref(jobId), label: ACTION_LABEL.scheduledTasks }];
    case EVENT_CLASS_ID.library:
      return [LIBRARY_ACTION];
    case EVENT_CLASS_ID.imports:
      return [DOWNLOADS_ACTION, LIBRARY_ACTION];
    case EVENT_CLASS_ID.downloads:
      return [DOWNLOADS_ACTION, DECISIONS_ACTION];
    case EVENT_CLASS_ID.settings:
      return [SETTINGS_ACTION];
    case EVENT_CLASS_ID.providers:
      return [providerAction(PROVIDER_KIND.site), providerAction(PROVIDER_KIND.downloadClient)];
    case EVENT_CLASS_ID.access:
      return [ACCESS_ACTION, TOKENS_ACTION];
    case EVENT_CLASS_ID.taste:
      return [TASTE_ACTION];
    case EVENT_CLASS_ID.notifications:
      return [NOTIFICATION_SETTINGS_ACTION];
    case EVENT_CLASS_ID.plugins:
      return [PLUGINS_ACTION];
    case EVENT_CLASS_ID.system:
      return [SETTINGS_ACTION];
  }
}

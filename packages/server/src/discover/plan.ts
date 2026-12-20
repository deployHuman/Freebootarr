import {
  planMovieWant,
  planTvWant,
  type DiscoverCard,
  type ScreenDiscoverMedia,
  type ScreenSeason,
  type TvWantMode,
  type WantedItemInput,
  type WantedQuality,
} from "@freebootarr/core";

export interface AvailabilityPlan {
  readonly releaseDate: string | null;
  readonly subjects: readonly { readonly season: number | null; readonly input: WantedItemInput }[];
}

export function availabilityPlan(
  media: ScreenDiscoverMedia,
  card: DiscoverCard,
  seasons: readonly ScreenSeason[],
  mode: TvWantMode,
  quality: WantedQuality | undefined,
  at: string,
): AvailabilityPlan {
  const releaseDate = card.date === "" ? null : card.date;
  if (media === "tv") {
    const plan = planTvWant(card, seasons, mode, at, quality);
    return {
      releaseDate,
      subjects: plan.wantedItems.map((input, index) => ({
        season: plan.seasonNumbers[index] ?? null,
        input,
      })),
    };
  }
  return { releaseDate, subjects: [{ season: null, input: planMovieWant(card, at, quality) }] };
}

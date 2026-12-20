/** One selectable site, resolved from `/api/sites`. */
export interface SiteChoice {
  id: string;
  name: string;
  enabled: boolean;
  configured: boolean;
}

export type DragItem =
  | { kind: "site"; siteId: string }
  | { kind: "tier"; index: number };

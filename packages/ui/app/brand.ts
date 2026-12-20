/**
 * The brand, in one place.
 *
 * `globals.css` repeats these colours as custom properties because CSS cannot
 * import TypeScript, and the bitmap icons are generated from `icon.svg`. All
 * three are one design and change together.
 */
export const BRAND = {
  /** The wordmark is lowercase in the lockup; prose says `Freebootarr`. */
  name: "freebootarr",
  displayName: "Freebootarr",
  tagline: "find. fetch. file.",
  /** The app background, and the `theme-color` a mobile browser paints. */
  background: "#0b0f14",
  /** The icon tile, and the ink on a brass field. */
  ink: "#101821",
  /** The hairline that keeps the tile readable on a dark browser. */
  inkEdge: "#2a3a4d",
  /** The mast. */
  brass: "#d9a441",
  /** The upper pennant, which catches the light. */
  brassHi: "#e6b45a",
  /** The lower pennant, in shade. */
  brassLo: "#c98f34",
} as const;

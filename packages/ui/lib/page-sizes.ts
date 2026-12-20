/**
 * The page sizes a list control may offer.
 *
 * Six screens each declared their own `[25, 50, 100, 200]`, which is one list
 * six times and a menu that can drift from what the server accepts.
 * `/api/features` publishes `limits.maxLimit`, so `pageSizes()` drops every size
 * above it — a server that lowers its ceiling cannot leave a control offering a
 * page the route would silently clamp. The floor is the one thing a screen still
 * chooses: a history reads better starting at 50.
 */
export const PAGE_SIZES = [25, 50, 100, 200] as const;

export function pageSizes(maxLimit: number | undefined, minimum = 25): readonly number[] {
  const offered = PAGE_SIZES.filter((size) => size >= minimum);
  if (maxLimit === undefined) return offered;
  const allowed = offered.filter((size) => size <= maxLimit);
  // A ceiling below every preferred size still needs one offerable page.
  return allowed.length > 0 ? allowed : [Math.max(minimum, maxLimit)];
}

/**
 * The element at `index`, or a failure that names the list.
 *
 * Tests index fixtures they have just built, so "it is there" is true — but with
 * `noUncheckedIndexedAccess` the compiler cannot know it, and `!` would hide a
 * genuinely short fixture behind a confusing `undefined`. This names the problem
 * instead.
 */
export function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) {
    throw new Error(`expected an element at index ${index}; the list has ${list.length}`);
  }
  return value;
}

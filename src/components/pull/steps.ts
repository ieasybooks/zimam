// Where the change keys go in the diff.

/** How near where the lines start a change can be and still be the one being read. */
const HERE = 4

/**
 * Where the change keys go, as a place among the diff's changes in reading order. Each change is in a file, by its
 * place, and where it shows below where the lines start (`y`) is known in the file being read (`here`) alone: a file
 * away from the screen isn't laid out, and its changes may not show where they will. The keys bring a change to the
 * middle of the screen, past where the lines start, so from the change they last went to (`last`), while it's in
 * sight, they go to the one after or before it. Otherwise they go to the first below where the lines start, or the last
 * above.
 */
export function changeTo(
  by: -1 | 1,
  changes: { file: number; y: number | null }[],
  here: number,
  last: number | null,
): number | null {
  if (last !== null) return changes[last + by] ? last + by : null
  const found =
    by === 1
      ? changes.findIndex(({ file, y }) => file > here || (file === here && y! > HERE))
      : changes.findLastIndex(({ file, y }) => file < here || (file === here && y! < -HERE))
  return found < 0 ? null : found
}

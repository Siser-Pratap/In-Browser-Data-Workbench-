/**
 * Where a run selection sits inside the tab's full text.
 *
 * Running a selection sends only that fragment to DuckDB, so anything that
 * comes back about it (a fix to put back, an error position) is relative to
 * the fragment and has to be mapped onto the buffer.
 */

/** The offset of `fragment` in `buffer`, or -1 unless it appears exactly once. */
function uniqueOffset(buffer: string, fragment: string): number {
  const first = buffer.indexOf(fragment);
  if (first === -1 || buffer.indexOf(fragment, first + 1) !== -1) return -1;
  return first;
}

/**
 * The buffer with `ran` replaced by `replacement`, or null when `ran` can no
 * longer be found (exactly once) in the buffer.
 */
export function replaceFragment(buffer: string, ran: string, replacement: string): string | null {
  if (buffer.trim() === ran.trim()) return replacement;
  const at = uniqueOffset(buffer, ran);
  if (at === -1) return null;
  return buffer.slice(0, at) + replacement + buffer.slice(at + ran.length);
}

/**
 * Turn a 1-based line/column inside `ran` into one inside `buffer`, or null
 * when `ran` can't be placed in the buffer.
 */
export function mapPosition(
  buffer: string,
  ran: string,
  position: { line: number; column: number },
): { line: number; column: number } | null {
  const at = buffer.trim() === ran.trim() ? buffer.indexOf(ran.trim()) : uniqueOffset(buffer, ran);
  if (at === -1) return null;
  const before = buffer.slice(0, at).split('\n');
  const startLine = before.length;
  const startColumn = before[before.length - 1]!.length + 1;
  return position.line === 1
    ? { line: startLine, column: startColumn + position.column - 1 }
    : { line: startLine + position.line - 1, column: position.column };
}

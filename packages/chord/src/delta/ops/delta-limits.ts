// Limits the two producers of ops share: the tracker's overlay and `diffRevisions`.

/** Most operations one batch holds before the producer falls back to replacing the root. */
export const MAX_DELTA_OPERATIONS = 4_096;

/** How much of the old string's tail `overlap()` scans when a producer looks for an edge the two strings share. */
export const DEFAULT_OVERLAP_SCAN = 65_536;

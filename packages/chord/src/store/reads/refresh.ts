// A keeper's refresh verdicts that are no run (slice 14 §3.2): what a commit step's changes make of a read's keeper
// short of running it again. Shared constants, one each: a refresh allocates nothing.

/** The changes cannot have changed the read: its keeper stays as it is. */
export const UNCHANGED = { kind: "unchanged" } as const;

/** The changes may have changed the read: it runs in the step. */
export const RUN = { kind: "run" } as const;

// State for apps: watchables, constants, writables, observers of native sources, and the derive helper `mapShared`.

export type { Watchable } from "../watch.ts";
export { mapShared } from "./derive.ts";
export type { NativeObservation, NativeObserver } from "./sources/native-source.ts";
export { constant } from "./sources/watchable.ts";
export type { Writable } from "./writable.ts";

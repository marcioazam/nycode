// The worker thread of `createNodeNycodeImages()`: nycode-images prepares images here, off the caller's event loop. The
// instance stays as long as the thread: the host's idle exit is the one clock, so no timer of the thread's own drops
// it between images the host still sends.
import { serveImages } from "../node/thread.ts";
import { installedNycodeImages } from "./installed.ts";

serveImages(installedNycodeImages({ kind: "thread" }));

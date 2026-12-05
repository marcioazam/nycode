// Links for apps: the link interface adapters implement, the in-memory pair, IPC and WebSocket links, the link that tells
// who closed it, the codecs a link may use, its limits per part and the compressor a host may bring.

export { binaryCodec } from "./codecs/binary.ts";
export { describeMessage, textCodec } from "./codecs/text.ts";
export { type Link, memoryLinkPair } from "./link.ts";
export type { Codec, Message } from "./protocol/message.ts";
export type { Compression, Inflated, PartLimits } from "./protocol/part.ts";
export { TellingLink, type TellingLinkEvents } from "./telling.ts";
export { type IpcPort, ipcLink } from "./transports/ipc.ts";
export { type WebSocketLike, webSocketLink } from "./transports/websocket.ts";

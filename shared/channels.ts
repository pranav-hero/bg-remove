export const requestChannels = [
  "app:info",
  "app:ping",
  "settings:get",
  "settings:update",
  "engine:start",
  "engine:status",
  "engine:bench",
  "engine:port",
  "clips:list",
  "clips:import",
  "clips:remove",
  "clips:reveal",
  "clips:choose",
  "clips:prepare",
  "objects:list",
  "objects:save",
  "seg:prepare",
  "track:run",
  "track:cancel",
  "masks:coverage",
  "jobs:list",
  "jobs:enqueue",
  "jobs:control",
  "outputs:list",
  "outputs:reveal",
  "outputs:open",
  "files:chooseDir",
  "files:chooseSavePath",
  "cache:stats",
  "cache:clear",
  "app:openLogs",
  "app:diagnostics",
] as const;

export type RequestChannel = (typeof requestChannels)[number];

export const eventChannels = ["app:settings-changed", "engine:status", "engine:event", "clips:changed", "clips:progress", "jobs:changed", "jobs:progress", "outputs:changed"] as const;

export type EventChannel = (typeof eventChannels)[number];

export function isRequestChannel(value: string): value is RequestChannel {
  return (requestChannels as readonly string[]).includes(value);
}

export function isEventChannel(value: string): value is EventChannel {
  return (eventChannels as readonly string[]).includes(value);
}

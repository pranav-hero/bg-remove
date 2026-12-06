import { constants, setPriority } from "node:os";

export function applyProcessPriority(pid: number, priority: "low" | "below-normal" | "normal"): void {
  try {
    setPriority(pid, priority === "low" ? constants.priority.PRIORITY_LOW : priority === "below-normal" ? 10 : 0);
  } catch {
    return;
  }
}

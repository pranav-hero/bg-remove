"use client";

import { useEffect } from "react";

export interface Shortcut {
  keys: string;
  label: string;
  group: string;
  handler: () => void;
  allowInInput?: boolean;
}

export const shortcutGroups = ["Playback", "Selection", "View", "Edit", "App"];

export function useShortcuts(shortcuts: Shortcut[], enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;
      const key = normalize(event);
      const match = shortcuts.find((entry) => entry.keys === key);
      if (!match) return;
      if (typing && !match.allowInInput) return;
      event.preventDefault();
      match.handler();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [shortcuts, enabled]);
}

export function normalize(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push("mod");
  if (event.shiftKey) parts.push("shift");
  if (event.altKey) parts.push("alt");
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase();
  parts.push(key === " " ? "space" : key);
  return parts.join("+");
}

export function findConflicts(shortcuts: Shortcut[]): string[] {
  const seen = new Map<string, string>();
  const conflicts: string[] = [];
  for (const shortcut of shortcuts) {
    const existing = seen.get(shortcut.keys);
    if (existing) conflicts.push(`${shortcut.keys}: ${existing} / ${shortcut.label}`);
    else seen.set(shortcut.keys, shortcut.label);
  }
  return conflicts;
}

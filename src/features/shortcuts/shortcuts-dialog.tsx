"use client";

import { Keyboard } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { shortcutRegistry } from "./registry";

export function ShortcutsDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" title="Keyboard shortcuts">
          <Keyboard />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Active outside text fields.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          {shortcutRegistry.map((shortcut) => (
            <div key={shortcut.keys} className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{shortcut.label}</span>
              <kbd className="bg-muted rounded px-1.5 py-0.5 font-mono text-[10px]">{shortcut.display}</kbd>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

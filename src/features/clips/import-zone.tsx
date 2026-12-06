"use client";

import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/ipc";
import { humanError } from "@/lib/errors";
import { useAppStore } from "@/lib/store";
import { toast } from "sonner";

export function ImportZone() {
  const importPaths = useAppStore((state) => state.importPaths);
  const importing = useAppStore((state) => state.importing);
  const [dragging, setDragging] = useState(false);
  const counter = useRef(0);

  useEffect(() => {
    const onDragEnter = (event: DragEvent) => {
      if (!event.dataTransfer) return;
      counter.current += 1;
      setDragging(true);
    };
    const onDragLeave = () => {
      counter.current = Math.max(0, counter.current - 1);
      if (counter.current === 0) setDragging(false);
    };
    const onDragOver = (event: DragEvent) => {
      event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      event.preventDefault();
      counter.current = 0;
      setDragging(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      const paths = files
        .map((file) => window.api?.pathForFile(file) ?? null)
        .filter((path): path is string => Boolean(path));
      if (paths.length === 0) {
        toast.error("No readable files in drop.");
        return;
      }
      void importPaths(paths).catch((error: unknown) => toast.error(humanError(error)));
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [importPaths]);

  const choose = () => {
    void request("clips:choose", {})
      .then((result) => importPaths(result.paths))
      .catch((error: unknown) => toast.error(humanError(error)));
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={choose} disabled={importing > 0}>
        <Upload />
        {importing > 0 ? `Importing ${importing}…` : "Import"}
      </Button>
      {dragging ? (
        <div className="bg-background/85 fixed inset-0 z-50 flex items-center justify-center">
          <div className="border-primary/70 bg-card flex flex-col items-center gap-2 border border-dashed px-12 py-8">
            <Upload className="text-muted-foreground size-6" />
            <p className="text-sm font-medium">Drop video clips to import</p>
            <p className="text-muted-foreground text-xs">Any common format. Metadata is probed on import.</p>
          </div>
        </div>
      ) : null}
    </>
  );
}

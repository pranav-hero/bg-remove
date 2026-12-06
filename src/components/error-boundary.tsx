"use client";

import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
}

interface State {
  message: string | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { message: null };

  static getDerivedStateFromError(error: unknown): State {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    void error;
  }

  override render(): ReactNode {
    if (this.state.message) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-10 text-center">
          <p className="text-sm font-medium">The interface hit an error.</p>
          <p className="text-muted-foreground max-w-md text-xs">{this.state.message}</p>
          <Button size="sm" onClick={() => this.setState({ message: null })}>
            Try again
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

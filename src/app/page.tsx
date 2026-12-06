import { ErrorBoundary } from "@/components/error-boundary";
import { AppShell } from "@/features/shell/app-shell";

export default function Home() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}

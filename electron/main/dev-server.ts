let devServerUrl: string | null = null;

export function setDevServerUrl(url: string): void {
  devServerUrl = url.replace(/\/+$/, "");
}

export function getDevServerUrl(): string {
  return devServerUrl ?? "";
}

export function devOrigin(): string {
  try {
    return new URL(getDevServerUrl()).origin;
  } catch {
    return "";
  }
}

export {};

declare global {
  interface Window {
    api?: {
      readonly platform: string;
      readonly requestChannels: readonly string[];
      readonly eventChannels: readonly string[];
      invoke(channel: string, input: unknown): Promise<unknown>;
      subscribe(channel: string, callback: (payload: unknown) => void): () => void;
      pathForFile(file: File): string | null;
    };
  }
}

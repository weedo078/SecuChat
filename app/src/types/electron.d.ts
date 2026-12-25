export {};

declare global {
  interface Window {
    electronAPI?: {
      platform: string;
      version: string;
      isElectron: boolean;
      i2pdBundled: boolean;

      // Storage IPC
      storageInvoke: (channel: string, ...args: unknown[]) => Promise<unknown>;

      // Auto-updater
      checkForUpdates?: () => Promise<void>;
      downloadUpdate?: () => Promise<{ success: boolean; error?: string }>;
      installUpdate?: () => Promise<void>;

      // App-Menüleiste (main -> renderer)
      onMenuCommand?: (callback: (command: string) => void) => (() => void);

      // Event listeners
      onUpdateChecking?: (callback: () => void) => (() => void);
      onUpdateAvailable?: (callback: (event: unknown, data: { version: string; releaseDate: string }) => void) => (() => void);
      onUpdateNotAvailable?: (callback: () => void) => (() => void);
      onUpdateProgress?: (callback: (event: unknown, data: { percent: number; speed: number }) => void) => (() => void);
      onUpdateDownloaded?: (callback: (event: unknown, data: { version: string }) => void) => (() => void);
      onUpdateError?: (callback: (event: unknown, error: string) => void) => (() => void);
    };
  }
}

import type { DramaCutAPI } from '../shared/ipc';

declare global {
  interface Window {
    dramacut: DramaCutAPI;
  }
}

export {};

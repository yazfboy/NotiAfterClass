export interface DesktopPickedExcel {
  path: string;
  name: string;
  data: ArrayBuffer;
}

export interface DesktopReadExcelResult {
  ok: boolean;
  path: string;
  name: string;
  data?: ArrayBuffer;
  error?: string;
}

export interface NotiDesktopBridge {
  isDesktop: true;
  getVersion(): Promise<string>;
  pickExcelFile(): Promise<DesktopPickedExcel | null>;
  readExcelFile(filePath: string): Promise<DesktopReadExcelResult>;
  openDataFolder(): Promise<boolean>;
  getAutoStart(): Promise<boolean>;
  setAutoStart(enabled: boolean): Promise<boolean>;
}

declare global {
  interface Window {
    notiDesktop?: NotiDesktopBridge;
  }
}

export function getDesktopBridge(): NotiDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return window.notiDesktop?.isDesktop ? window.notiDesktop : null;
}

export function isDesktopEnvironment(): boolean {
  return getDesktopBridge() !== null;
}

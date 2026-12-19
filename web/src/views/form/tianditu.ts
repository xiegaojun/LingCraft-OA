/** 天地图选点：Key 解析（环境变量 VITE_TIANDITU_KEY 或本地设置 lingcraft_tdt_key）与脚本加载 */
export interface TdtPoint {
  lng: number;
  lat: number;
  address?: string;
}

export interface TdtLngLat {
  getLng(): number;
  getLat(): number;
}

export interface TdtMapLike {
  centerAndZoom?(lnglat: unknown, zoom: number): void;
  addEventListener?(type: string, handler: (event: { lnglat: TdtLngLat }) => void): void;
  on?(type: string, handler: (event: { lnglat: TdtLngLat }) => void): void;
  clearOverlays?(): void;
  addOverlay?(overlay: unknown): void;
  destroy?(): void;
}

export interface TdtNamespace {
  Map: new (container: HTMLElement | string) => TdtMapLike;
  LngLat: new (lng: number, lat: number) => TdtLngLat;
  Marker: new (lnglat: TdtLngLat) => unknown;
}

declare global {
  interface Window {
    T?: TdtNamespace;
  }
}

/** 本地设置存储键：设置天地图 Key 后可在地图选点组件中启用地图（环境变量优先） */
export const TIANDITU_KEY_STORAGE = 'lingcraft_tdt_key';

export function resolveTiandituKey(): string {
  const envKey = typeof import.meta.env.VITE_TIANDITU_KEY === 'string' ? import.meta.env.VITE_TIANDITU_KEY : '';
  let stored: string;
  try {
    stored = window.localStorage.getItem(TIANDITU_KEY_STORAGE) ?? '';
  } catch {
    stored = '';
  }
  return (envKey || stored).trim();
}

let scriptPromise: Promise<void> | null = null;

/** 按需加载天地图 JS API（v4.0）；加载失败时允许下次重试 */
export function loadTianditu(apiKey: string): Promise<void> {
  if (typeof window !== 'undefined' && window.T) {
    return Promise.resolve();
  }
  if (scriptPromise) {
    return scriptPromise;
  }
  scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://api.tianditu.gov.cn/api?v=4.0&tk=${encodeURIComponent(apiKey)}`;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('天地图脚本加载失败'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

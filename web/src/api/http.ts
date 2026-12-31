import axios, { type AxiosError, type AxiosRequestConfig } from 'axios';
import type { ApiEnvelope } from '@/types/api';

export const TOKEN_STORAGE_KEY = 'lingcraft_oa_token';

export class ApiError extends Error {
  readonly status: number;
  readonly code: number;
  readonly data: unknown;

  constructor(status: number, code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

let unauthorizedHandler: (() => void) | null = null;

/** Registers the callback invoked whenever the backend answers 401 (token missing/expired/invalid). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function handleUnauthorized(): void {
  unauthorizedHandler?.();
}

const instance = axios.create({
  baseURL: '/api',
  timeout: 15000,
});

instance.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  return config;
});

instance.interceptors.response.use(
  (response) => {
    const envelope = response.data as ApiEnvelope<unknown> | undefined;
    if (envelope && typeof envelope.code === 'number' && envelope.code !== 0) {
      if (envelope.code === 401) {
        handleUnauthorized();
      }
      return Promise.reject(
        new ApiError(response.status, envelope.code, envelope.message || '请求失败', envelope.data),
      );
    }
    return response;
  },
  async (error: AxiosError<ApiEnvelope<unknown> | Blob>) => {
    const status = error.response?.status ?? 0;
    let payload: unknown = error.response?.data;
    // 二进制下载（responseType: blob）出错时后端仍返回 JSON 响应体，这里解析出真实错误信息
    if (payload instanceof Blob) {
      try {
        payload = JSON.parse(await payload.text());
      } catch {
        payload = undefined;
      }
    }
    const envelope = payload && typeof payload === 'object' ? (payload as ApiEnvelope<unknown>) : undefined;
    const code = typeof envelope?.code === 'number' ? envelope.code : status || -1;
    const message = envelope?.message || error.message || '网络异常，请稍后重试';
    if (status === 401 || code === 401) {
      handleUnauthorized();
    }
    return Promise.reject(new ApiError(status, code, message, envelope?.data));
  },
);

export async function request<T>(config: AxiosRequestConfig): Promise<T> {
  const response = await instance.request<ApiEnvelope<T>>(config);
  return response.data.data;
}

/** 下载二进制响应（如文件下载）：跳过统一响应解包，直接返回 Blob */
export async function requestBlob(config: AxiosRequestConfig): Promise<Blob> {
  const response = await instance.request<Blob>({ ...config, responseType: 'blob' });
  return response.data;
}

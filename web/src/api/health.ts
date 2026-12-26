import { request } from './http';

export interface MaintenanceState {
  active: boolean;
  action: string | null;
  taskId: string | null;
  message: string;
  since: string | null;
}

export interface HealthStatus {
  status: 'ok' | 'maintenance';
  db: boolean;
  maintenance?: MaintenanceState;
}

/** 运维探活接口（维护态下仍放行，返回 status='maintenance' 与维护信息） */
export function fetchHealth(): Promise<HealthStatus> {
  return request<HealthStatus>({ url: '/health', method: 'GET', timeout: 10000 });
}

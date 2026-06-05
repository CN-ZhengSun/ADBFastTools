import { Device } from '../types/adb';
import { AiAnalyzeRequest, AiAnalyzeResponse, DeepSeekStartupMonitorRequest, DeepSeekStartupMonitorResponse, ImportLocalModelsResponse, StopStartupMonitorResponse } from '../types/ai';

type ApiError = { success?: false; error?: string; stderr?: string };
type ExecuteResponse = { success?: boolean; stdout?: string; stderr?: string; error?: string };
type DevicesResponse = { success?: boolean; devices?: Device[]; error?: string };

async function parseJsonResponse<T>(res: Response, url?: string): Promise<T> {
  const raw = await res.text();
  let data: unknown = {};
  if (raw.trim()) {
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`响应不是合法 JSON（HTTP ${res.status}）`);
    }
  }

  const asErr = data as ApiError;
  if (!res.ok || asErr.success === false) {
    if (res.status === 404 && url === '/api/ai/log-analyze') {
      throw new Error('AI分析接口不存在，请重启应用；若为安装版，请重新打包后再安装。');
    }
    if (res.status === 404 && url?.startsWith('/api/startup-monitor')) {
      throw new Error('启动自监测接口不存在，请重启源码服务后再试。');
    }
    throw new Error(asErr.error || asErr.stderr || `请求失败（HTTP ${res.status}）`);
  }
  return data as T;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<T>(res, url);
}

export async function getDevices(): Promise<DevicesResponse> {
  const res = await fetch('/api/devices');
  return parseJsonResponse<DevicesResponse>(res, '/api/devices');
}

export async function executeAdb(command: string, device?: string): Promise<ExecuteResponse> {
  return postJson<ExecuteResponse>('/api/execute', { command, device });
}

export async function connectAdb(address: string): Promise<ExecuteResponse> {
  return postJson<ExecuteResponse>('/api/connect', { address });
}

export async function disconnectAdb(address: string): Promise<ExecuteResponse> {
  return postJson<ExecuteResponse>('/api/disconnect', { address });
}

export async function openScreenrecordStream(
  device: string,
  bitrate: string,
  signal?: AbortSignal
): Promise<Response> {
  return fetch(`/api/screenrecord?device=${encodeURIComponent(device)}&bitrate=${encodeURIComponent(bitrate)}`, {
    signal,
  });
}

export async function pickLocalPath(type: 'file' | 'directory'): Promise<Response> {
  return fetch(`/api/fs/pick?type=${type}`);
}

export function buildStreamUrl(command: string, device: string, filters?: string[]): string {
  let url = `/api/stream?command=${encodeURIComponent(command)}&device=${encodeURIComponent(device)}`;
  if (filters && filters.length > 0) {
    url += `&filters=${encodeURIComponent(JSON.stringify(filters))}`;
  }
  return url;
}

export async function analyzeLogsWithAi(payload: AiAnalyzeRequest): Promise<AiAnalyzeResponse> {
  return postJson<AiAnalyzeResponse>('/api/ai/log-analyze', payload);
}

export async function runDeepSeekStartupMonitor(
  payload: DeepSeekStartupMonitorRequest
): Promise<DeepSeekStartupMonitorResponse> {
  return postJson<DeepSeekStartupMonitorResponse>('/api/startup-monitor/deepseek-web', payload);
}

export async function stopStartupMonitor(): Promise<StopStartupMonitorResponse> {
  return postJson<StopStartupMonitorResponse>('/api/startup-monitor/stop', {});
}

export async function importLocalModelConfigs(): Promise<ImportLocalModelsResponse> {
  return postJson<ImportLocalModelsResponse>('/api/models/import-local', {});
}

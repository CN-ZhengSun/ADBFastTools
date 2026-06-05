export type AiModelConfig = {
  id: string;
  modelName: string;
  apiKey: string;
  baseUrl?: string;
};

export type AiAnalyzeRequest = {
  apiKey: string;
  model: string;
  baseUrl?: string;
  packageName: string;
  summary: string;
  filteredLogs?: string[];
  sampleLogs: string[];
};

export type AiAnalyzeResponse = {
  success: boolean;
  conclusion?: string;
  analyzedLines?: number;
  logFilePath?: string;
  chunkCount?: number;
  error?: string;
};

export type DeepSeekStartupMonitorRequest = {
  device?: string;
  packageName: string;
  durationSeconds?: number;
};

export type DeepSeekStartupMonitorResponse = {
  success: boolean;
  conclusion?: string;
  scannedLines?: number;
  issueCount?: number;
  contextLineCount?: number;
  contextRangeCount?: number;
  rawFilePath?: string;
  issueFilePath?: string;
  stderr?: string;
  error?: string;
};

export type StopStartupMonitorResponse = {
  success: boolean;
  stopped?: boolean;
  error?: string;
};

export type ImportedModelConfig = {
  modelName: string;
  apiKey: string;
  baseUrl: string;
};

export type ImportLocalModelsResponse = {
  success: boolean;
  models?: ImportedModelConfig[];
  sourcePath?: string;
  skippedBlocks?: number;
  error?: string;
};

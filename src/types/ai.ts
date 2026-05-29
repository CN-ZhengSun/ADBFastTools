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

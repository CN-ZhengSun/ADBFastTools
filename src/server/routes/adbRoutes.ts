import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import type { Express } from "express";
import { AdbShellManager } from "../adbShellManager.js";
import { analyzeWithDeepSeekWeb } from "../deepseekWebAutomation.js";
import {
  isValidAdbConnectAddress,
  isValidDeviceId,
  isValidPackageName,
} from "../security.js";

type DeviceRow = {
  id: string;
  state: string;
  name?: string;
  androidVersion?: string;
  apiLevel?: string;
  statusLabel?: string;
  displayName?: string;
};

type AiLogAnalyzeBody = {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  packageName?: string;
  summary?: string;
  filteredLogs?: string[];
  sampleLogs?: string[];
};

type StartupMonitorBody = {
  device?: string;
  packageName?: string;
  durationSeconds?: number;
};

type ImportedModelConfig = {
  modelName: string;
  apiKey: string;
  baseUrl: string;
};

let activeStartupLogcat: { child: ReturnType<typeof spawn>; stop: () => void } | null = null;
const activeScreenRecordings = new Map<
  string,
  {
    child: ReturnType<typeof spawn>;
    device?: string;
    devicePath: string;
    localPath: string;
    fileName: string;
    stderr: string;
    stdout: string;
    closed: boolean;
    closePromise: Promise<void>;
  }
>();

const SCREENSHOT_REDIRECT_RE =
  /^exec-out\s+screencap\s+-p\s*>\s*(?:"([^"]+)"|'([^']+)'|(.+))$/i;
const ADB_PULL_RE =
  /^pull\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i;
const SAFE_FILE_NAME_RE = /^[^\\/\r\n\0;&|`<>$]{1,128}$/;
const SAFE_LOCAL_DIR_RE = /^[^\r\n\0<>|`]{1,1024}$/;
const SAFE_LOCAL_APK_PATH_RE = /^[^\r\n\0<>|`]{1,4096}$/;
const DEFAULT_SCREENRECORD_RESOLUTION = "landscape-720";
const DEFAULT_SCREENRECORD_BITRATE = "8000000";
const SCREENRECORD_RESOLUTION_OPTIONS = new Set([
  "portrait-720",
  "portrait-1080",
  "landscape-720",
  "landscape-1080",
  "720x1280",
  "1080x1920",
  "1280x720",
  "1920x1080",
  "default",
]);

function parseScreenshotRedirectPath(command: string): string | null {
  const match = command.trim().match(SCREENSHOT_REDIRECT_RE);
  if (!match) return null;
  const rawPath = (match[1] || match[2] || match[3] || "").trim();
  if (!rawPath) return null;
  return path.resolve(rawPath);
}

function ensurePullDestination(command: string): void {
  const match = command.trim().match(ADB_PULL_RE);
  if (!match) return;

  const rawDest = (match[4] || match[5] || match[6] || "").trim();
  if (!rawDest) return;

  const normalizedDest = path.resolve(rawDest);
  const targetDir = /[\\/]$/.test(rawDest) ? normalizedDest : path.dirname(normalizedDest);
  fs.mkdirSync(targetDir, { recursive: true });
}

function normalizeSafeLocalDir(value: unknown): string {
  const raw = typeof value === "string" && value.trim() ? value.trim() : ".";
  if (!SAFE_LOCAL_DIR_RE.test(raw)) {
    throw new Error("保存路径包含非法字符");
  }
  const resolved = path.resolve(raw);
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function buildAdbArgs(device: string | undefined, args: string[]) {
  const result: string[] = [];
  if (device && device !== "all") {
    result.push("-s", device);
  }
  result.push(...args);
  return result;
}

function shellEscapeForAdb(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function runAdbStrict(
  device: string | undefined,
  args: string[],
  options: { timeoutMs?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("adb", buildAdbArgs(device, args), { shell: false });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`adb 命令超时: ${args.join(" ")}`));
    }, options.timeoutMs ?? 30000);

    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error(stderr || stdout || `adb 退出码 ${code}: ${args.join(" ")}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function runLocalTool(
  command: string,
  args: string[],
  options: { timeoutMs?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`${command} 执行超时`));
    }, options.timeoutMs ?? 30000);

    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error(stderr || stdout || `${command} 退出码 ${code}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function analyzeApkPackageName(apkPath: string) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "adbtools-apk-"));
  const tempApkPath = path.join(tempDir, "app.apk");
  try {
    fs.copyFileSync(apkPath, tempApkPath);
    const { stdout } = await runLocalTool("aapt", ["dump", "badging", tempApkPath], { timeoutMs: 30000 }).catch((err) => {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error("未找到 aapt，请确认 Android SDK build-tools 已安装并加入 PATH。");
      }
      throw err;
    });
    const match = stdout.match(/package:\s+name='([^']+)'/);
    const packageName = match?.[1]?.trim() || "";
    if (!packageName || !isValidPackageName(packageName)) {
      throw new Error("未能从 APK 中解析出合法包名。");
    }
    return packageName;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function waitForRecordingStarted(recording: { closed: boolean; stderr: string; closePromise: Promise<void> }) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!recording.closed) {
        resolve();
        return;
      }
      reject(new Error(recording.stderr || "录屏进程已提前退出"));
    }, 800);
    recording.closePromise.then(() => {
      if (!recording.closed) return;
      clearTimeout(timer);
      reject(new Error(recording.stderr || "录屏进程已提前退出"));
    });
  });
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function roundToEven(value: number) {
  return Math.max(2, Math.round(value / 2) * 2);
}

function getFallbackScreenrecordSize(preset: string) {
  switch (preset) {
    case "portrait-720":
      return "720x1280";
    case "portrait-1080":
      return "1080x1920";
    case "landscape-1080":
      return "1920x1080";
    case "landscape-720":
    default:
      return "1280x720";
  }
}

async function getDeviceScreenSize(device: string | undefined) {
  const { stdout } = await runAdbStrict(device, ["shell", "wm", "size"], { timeoutMs: 10000 });
  const matches = [...stdout.matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)];
  const match = matches[matches.length - 1];
  if (!match) {
    throw new Error("无法读取设备屏幕尺寸");
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("设备屏幕尺寸非法");
  }
  return { width, height };
}

async function resolveScreenrecordSize(device: string | undefined, resolution: string) {
  if (resolution === "default") return null;
  if (/^\d+x\d+$/.test(resolution)) return resolution;

  const targetShortSide = resolution.endsWith("1080") ? 1080 : 720;
  try {
    const { width, height } = await getDeviceScreenSize(device);
    const shortSide = Math.min(width, height);
    const longSide = Math.max(width, height);
    const scaledShortSide = Math.min(targetShortSide, shortSide);
    const scaledLongSide = roundToEven((longSide * scaledShortSide) / shortSide);
    const evenShortSide = roundToEven(scaledShortSide);
    return resolution.startsWith("portrait")
      ? `${evenShortSide}x${scaledLongSide}`
      : `${scaledLongSide}x${evenShortSide}`;
  } catch {
    return getFallbackScreenrecordSize(resolution);
  }
}

async function listScreenrecordPids(device: string | undefined) {
  const command = "pidof screenrecord 2>/dev/null || ps -A | awk '/[s]creenrecord/ {print $2}'";
  const { stdout } = await runAdbStrict(device, ["shell", "sh", "-c", command], { timeoutMs: 8000 }).catch(() => ({
    stdout: "",
    stderr: "",
  }));
  return stdout
    .trim()
    .split(/\s+/)
    .filter((item) => /^\d+$/.test(item));
}

async function waitForDeviceScreenrecordExit(device: string | undefined, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = await listScreenrecordPids(device);
    if (pids.length === 0) return true;
    await delay(500);
  }
  return false;
}

async function stopDeviceScreenrecord(device: string | undefined) {
  const stopCommands = [
    "pids=$(pidof screenrecord 2>/dev/null || ps -A | awk '/[s]creenrecord/ {print $2}'); for p in $pids; do kill -2 $p 2>/dev/null || kill -INT $p 2>/dev/null; done; exit 0",
    "pkill -2 screenrecord 2>/dev/null || toybox pkill -2 screenrecord 2>/dev/null || killall -2 screenrecord 2>/dev/null || true",
  ];
  for (const command of stopCommands) {
    await runAdbStrict(device, ["shell", "sh", "-c", command], { timeoutMs: 10000 }).catch(() => ({
      stdout: "",
      stderr: "",
    }));
    if (await waitForDeviceScreenrecordExit(device, 3000)) return true;
  }
  return waitForDeviceScreenrecordExit(device, 10000);
}

async function cleanupFailedRecording(recording: {
  child: ReturnType<typeof spawn>;
  device?: string;
  devicePath: string;
}) {
  try {
    if (!recording.child.killed) {
      recording.child.kill();
    }
  } catch {
    // Ignore cleanup failures.
  }
  await stopDeviceScreenrecord(recording.device).catch(() => undefined);
  await runAdbStrict(recording.device, ["shell", "rm", recording.devicePath], {
    timeoutMs: 10000,
  }).catch(() => undefined);
}

function runScreencapToFile(device: string | undefined, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const args: string[] = [];
    if (device && device !== "all") {
      args.push("-s", device);
    }
    args.push("exec-out", "screencap", "-p");

    const child = spawn("adb", args, { shell: false });
    const chunks: Buffer[] = [];
    let stderr = "";

    child.stdout.on("data", (data: Buffer) => chunks.push(data));
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr || `adb 进程退出，退出码 ${code}`));
        return;
      }
      const buffer = Buffer.concat(chunks);
      if (buffer.length === 0) {
        reject(new Error("截图输出为空"));
        return;
      }
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, buffer);
      resolve();
    });
  });
}

function validateExecuteCommand(command: unknown): { ok: true; command: string } | { ok: false; error: string } {
  if (typeof command !== "string") {
    return { ok: false, error: "鍛戒护蹇呴』鏄瓧绗︿覆" };
  }
  const normalized = command.trim();
  if (!normalized) {
    return { ok: false, error: "鍛戒护涓嶈兘涓虹┖" };
  }
  if (normalized.length > 2000) {
    return { ok: false, error: "命令过长（最大 2000 字符）" };
  }
  if (/[\r\n]/.test(normalized)) {
    return { ok: false, error: "不允许多行命令" };
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    return { ok: false, error: "命令包含非法控制字符" };
  }
  const isScreenshotRedirect = Boolean(parseScreenshotRedirectPath(normalized));
  if (!isScreenshotRedirect && /[<>|]/.test(normalized)) {
    return { ok: false, error: "execute 接口不支持 shell 重定向或管道符" };
  }
  return { ok: true, command: normalized };
}

function validatePositiveIntegerText(
  value: unknown,
  fallback: string,
  min: number,
  max: number
) {
  const raw = typeof value === "string" ? value.trim() : fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return String(Math.min(Math.max(parsed, min), max));
}

function validatePublicApiBaseUrl(value: string) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") {
      return { ok: false as const, error: "Base URL 必须使用 HTTPS" };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "::1" ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return { ok: false as const, error: "Base URL 不允许指向本机或内网地址" };
    }
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: "Base URL 格式非法" };
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function getLocalModelSearchRoots() {
  const routeDir = path.dirname(fileURLToPath(import.meta.url));
  const processWithResources = process as NodeJS.Process & { resourcesPath?: string };
  const roots = [
    process.cwd(),
    path.resolve(routeDir, "../../.."),
    path.resolve(routeDir, "../../../.."),
    processWithResources.resourcesPath
      ? path.join(processWithResources.resourcesPath, "app")
      : "",
    path.join(path.dirname(process.execPath || ""), "resources", "app"),
  ].filter(Boolean);

  return Array.from(new Set(roots.map((root) => path.resolve(root))));
}

function findLocalModelFile() {
  const names = [
    path.join("AIModles", "modles.md"),
    path.join("AIModels", "models.md"),
    path.join("AIModels", "modles.md"),
    path.join("AIModles", "models.md"),
  ];
  const candidates = getLocalModelSearchRoots().flatMap((root) =>
    names.map((name) => path.join(root, name))
  );
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function isExampleModelLine(line: string) {
  return /示例|例如|example|demo|your_|your-|placeholder|模型名称|api\s*key|base\s*url/i.test(
    line
  );
}

function isLikelyBaseUrl(line: string) {
  return /^https?:\/\/\S+/i.test(line);
}

function parseLocalModelFile(rawText: string): {
  models: ImportedModelConfig[];
  skippedBlocks: number;
} {
  const lines = rawText
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith(">"));

  const models: ImportedModelConfig[] = [];
  let skippedBlocks = 0;

  for (let i = 0; i < lines.length; i += 3) {
    const block = lines.slice(i, i + 3);
    if (block.length < 3) {
      skippedBlocks += 1;
      continue;
    }

    const [modelName, apiKey, baseUrl] = block;
    if (
      !modelName ||
      !apiKey ||
      !isLikelyBaseUrl(baseUrl) ||
      block.some(isExampleModelLine)
    ) {
      skippedBlocks += 1;
      continue;
    }

    models.push({ modelName, apiKey, baseUrl });
  }

  return { models, skippedBlocks };
}

function isErrorLevelLogLine(line: string) {
  const text = line.trim();
  const threadtimeMatch = text.match(
    /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+([VDIWEF])\s+/i
  );
  if (threadtimeMatch?.[1]?.toUpperCase() === "E") return true;

  const briefMatch = text.match(/^([VDIWEF])\/[^\s:]+/i);
  return briefMatch?.[1]?.toUpperCase() === "E";
}

function isRuleIssueLine(line: string) {
  return /ANR in|Application Not Responding|FATAL EXCEPTION|AndroidRuntime|RuntimeException|IllegalStateException|NullPointerException|signal\s+\d+\s+\(SIG[A-Z0-9]+\)|Process\s+[A-Za-z0-9._:$]+\s+has died|\bwatchdog\b/i.test(
    line
  );
}

function buildContextLines(lines: string[], triggerIndexes: number[], context = 50) {
  if (triggerIndexes.length === 0) {
    return { output: [] as string[], ranges: [] as Array<{ start: number; end: number }> };
  }

  const ranges = triggerIndexes
    .map((idx) => ({
      start: Math.max(0, idx - context),
      end: Math.min(lines.length - 1, idx + context),
    }))
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (!previous || range.start > previous.end + 1) {
      merged.push({ ...range });
    } else {
      previous.end = Math.max(previous.end, range.end);
    }
  }

  const output: string[] = [];
  for (const range of merged) {
    output.push(`==== 问题日志上下文: L${range.start + 1}-L${range.end + 1} ====`);
    for (let i = range.start; i <= range.end; i += 1) {
      output.push(`L${i + 1}: ${lines[i]}`);
    }
  }

  return { output, ranges: merged };
}

function buildDeepSeekStartupPrompt(params: {
  packageName: string;
  issueFilePath: string;
  totalLines: number;
  issueCount: number;
  issueLogs: string;
}) {
  return [
    "你是 Android 启动日志分析助手。请分析下面的问题日志上下文，判断目标应用启动阶段是否存在 ANR、崩溃、无响应、E级错误或其他风险。",
    "",
    `目标包名: ${params.packageName || "未指定"}`,
    `问题日志文件: ${params.issueFilePath}`,
    `问题日志总行数: ${params.totalLines}`,
    `本地触发点数量: ${params.issueCount}`,
    "",
    "日志内容如下，证据必须引用这里的 L 行号：",
    params.issueLogs,
    "",
    "请严格按以下纯文本格式输出，不要使用 Markdown 符号，不要使用 #、**、```、项目符号：",
    "",
    "一、总体风险结论",
    "根据分析，......",
    "",
    "二、错误清单",
    "1. 高风险错误",
    "(1) 错误标题",
    "错误原因：......",
    "风险影响：......",
    "证据：Lx, Ly 或 Lx-Ly",
    "2. 中风险错误",
    "(1) 错误标题",
    "错误原因：......",
    "风险影响：......",
    "证据：Lx, Ly 或 Lx-Ly",
    "3. 低风险错误",
    "(1) 错误标题",
    "错误原因：......",
    "风险影响：......",
    "证据：Lx, Ly 或 Lx-Ly",
    "",
    "三、建议动作",
    "1. 标题名称",
    "参考建议：......",
    "2. 标题名称",
    "参考建议：......",
    "",
    "硬性要求：",
    "相同类型错误要合并说明，不同类型错误要展开说明。",
    "错误清单必须按高风险、中风险、低风险排序。",
    "所有 E 级日志只要出现就必须解释是什么错误、有什么影响；如果不影响应用可用性，归为低风险。",
    "证据只能写日志文件行号，不要粘贴原始日志。",
    "建议动作里不要出现“建议标题”字样，说明行统一使用“参考建议：”。",
  ].join("\n");
}

function captureStartupLogcat(
  durationSeconds: number,
  device?: string
): Promise<{ lines: string[]; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args: string[] = [];
    if (device && device !== "all") {
      args.push("-s", device);
    }
    args.push("logcat");

    const child = spawn("adb", args, { shell: false });
    const lines: string[] = [];
    let stdoutBuffer = "";
    let stderr = "";
    let completed = false;

    const finish = () => {
      if (completed) return;
      completed = true;
      if (activeStartupLogcat?.child === child) {
        activeStartupLogcat = null;
      }
      if (stdoutBuffer.trim()) lines.push(stdoutBuffer.trimEnd());
      resolve({ lines, stderr });
    };

    child.stdout.on("data", (data: Buffer) => {
      stdoutBuffer += data.toString();
      const chunks = stdoutBuffer.split("\n");
      stdoutBuffer = chunks.pop() || "";
      for (const line of chunks) {
        if (line.trim()) lines.push(line.trimEnd());
      }
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    child.on("error", reject);
    child.on("close", finish);

    const timer = setTimeout(() => {
      child.kill();
      finish();
    }, durationSeconds * 1000);

    activeStartupLogcat = {
      child,
      stop: () => {
        clearTimeout(timer);
        child.kill();
        finish();
      },
    };
  });
}

async function callAiWithFallback(
  apiBase: string,
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const parseJsonLike = (rawText: string) => {
    if (!rawText.trim()) return {};
    try {
      return JSON.parse(rawText);
    } catch {
      return {};
    }
  };

  const chatResponse = await fetch(`${apiBase}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  const chatRaw = await chatResponse.text();
  const chatPayload: any = parseJsonLike(chatRaw);
  if (chatResponse.ok) {
    const content = chatPayload?.choices?.[0]?.message?.content;
    if (!isNonEmptyString(content)) {
      throw new Error("AI 返回为空");
    }
    return content;
  }

  if (chatResponse.status === 404) {
    const responsesRes = await fetch(`${apiBase}/responses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        input: [
          {
            role: "system",
            content: [{ type: "input_text", text: systemPrompt }],
          },
          {
            role: "user",
            content: [{ type: "input_text", text: userPrompt }],
          },
        ],
      }),
    });

    const responsesRaw = await responsesRes.text();
    const responsesPayload: any = parseJsonLike(responsesRaw);
    if (!responsesRes.ok) {
      const message =
        responsesPayload?.error?.message ||
        chatPayload?.error?.message ||
        `AI 请求失败 (HTTP ${responsesRes.status})`;
      throw new Error(message);
    }
    const outputText =
      responsesPayload?.output_text ||
      responsesPayload?.output?.[0]?.content?.[0]?.text;
    if (!isNonEmptyString(outputText)) {
      throw new Error("AI 返回为空");
    }
    return outputText;
  }

  const message =
    chatPayload?.error?.message ||
    `AI 请求失败 (HTTP ${chatResponse.status})`;
  throw new Error(message);
}

export function registerAdbRoutes(app: Express, adbManager: AdbShellManager) {
  const deviceInfoCache = new Map<
    string,
    { name: string; androidVersion: string; apiLevel: string }
  >();

  const getStatusLabel = (state: string) => {
    const normalized = (state || "").toLowerCase();
    if (normalized === "device") return "ONLINE";
    if (normalized === "offline") return "OFFLINE";
    if (normalized === "unauthorized") return "UNAUTHORIZED";
    if (normalized === "recovery") return "RECOVERY";
    if (!normalized) return "UNKNOWN";
    return normalized.toUpperCase();
  };

  const buildDisplayName = (row: DeviceRow) => {
    const name = row.name || "Unknown Device";
    const version = row.androidVersion || "?";
    const api = row.apiLevel || "?";
    return `${name} Android ${version}, API ${api} [${row.statusLabel}]`;
  };

  const fetchDeviceMeta = async (deviceId: string) => {
    const manufacturerRes = await adbManager.executeSafe(
      "shell getprop ro.product.manufacturer",
      deviceId
    );
    const modelRes = await adbManager.executeSafe(
      "shell getprop ro.product.model",
      deviceId
    );
    const versionRes = await adbManager.executeSafe(
      "shell getprop ro.build.version.release",
      deviceId
    );
    const apiRes = await adbManager.executeSafe(
      "shell getprop ro.build.version.sdk",
      deviceId
    );

    const manufacturer = (manufacturerRes.stdout || "").trim();
    const model = (modelRes.stdout || "").trim();
    const name =
      `${manufacturer} ${model}`.trim() || manufacturer || model || "Unknown Device";
    const androidVersion = (versionRes.stdout || "").trim() || "?";
    const apiLevel = (apiRes.stdout || "").trim() || "?";

    return { name, androidVersion, apiLevel };
  };

  app.get("/api/devices", async (req, res) => {
    try {
      const { stdout, stderr } = await adbManager.executeSafe("devices");
      const lines = stdout.split("\n").slice(1);
      const baseRows = lines
        .filter((line) => line.trim().length > 0 && line.includes("\t"))
        .map((line) => {
          const [id, state] = line.split("\t");
          return { id: id?.trim() || "", state: state?.trim() || "" };
        });

      const devices: DeviceRow[] = await Promise.all(
        baseRows.map(async (row) => {
          const statusLabel = getStatusLabel(row.state);
          let meta = deviceInfoCache.get(row.id);

          if (row.state === "device") {
            try {
              meta = await fetchDeviceMeta(row.id);
              deviceInfoCache.set(row.id, meta);
            } catch {
              // Keep previous cache when metadata query fails.
            }
          }

          const hydrated: DeviceRow = {
            ...row,
            name: meta?.name || "Unknown Device",
            androidVersion: meta?.androidVersion || "?",
            apiLevel: meta?.apiLevel || "?",
            statusLabel,
          };
          hydrated.displayName = buildDisplayName(hydrated);
          return hydrated;
        })
      );

      res.json({ success: true, devices, error: stderr });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message || "鑾峰彇璁惧鍒楄〃澶辫触" });
    }
  });
  app.post("/api/execute", async (req, res) => {
    const { command, device } = req.body ?? {};
    if (!isValidDeviceId(device)) {
      res.status(400).json({ success: false, error: "设备 ID 非法" });
      return;
    }
    const validated = validateExecuteCommand(command);
    if (!validated.ok) {
      const message = (validated as { ok: false; error: string }).error;
      res.status(400).json({ success: false, error: message });
      return;
    }

    const screenshotPath = parseScreenshotRedirectPath(validated.command);
    if (screenshotPath) {
      try {
        await runScreencapToFile(device, screenshotPath);
        res.json({
          success: true,
          stdout: `鎴浘宸蹭繚瀛樺埌: ${screenshotPath}`,
          stderr: "",
        });
      } catch (e: any) {
        res.status(500).json({ success: false, error: e.message || "淇濆瓨鎴浘澶辫触" });
      }
      return;
    }

    try {
      ensurePullDestination(validated.command);
      const { stdout, stderr } = await adbManager.executeSafe(validated.command, device, {
        timeoutMs: 120000,
        maxOutputBytes: 16 * 1024 * 1024,
      });
      res.json({ success: true, stdout, stderr });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message || "命令执行失败" });
    }
  });

  app.post("/api/apk/package-name", async (req, res) => {
    const apkPath = typeof req.body?.apkPath === "string" ? req.body.apkPath.trim() : "";
    if (!apkPath || !SAFE_LOCAL_APK_PATH_RE.test(apkPath)) {
      res.status(400).json({ success: false, error: "APK 路径非法" });
      return;
    }
    const resolvedApkPath = path.resolve(apkPath);
    if (!resolvedApkPath.toLowerCase().endsWith(".apk")) {
      res.status(400).json({ success: false, error: "请选择 .apk 文件" });
      return;
    }
    const stat = fs.existsSync(resolvedApkPath) ? fs.statSync(resolvedApkPath) : null;
    if (!stat || !stat.isFile()) {
      res.status(404).json({ success: false, error: "APK 文件不存在" });
      return;
    }

    try {
      const packageName = await analyzeApkPackageName(resolvedApkPath);
      res.json({ success: true, packageName });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || "分析 APK 包名失败" });
    }
  });

  app.post("/api/screenrecord-file/start", async (req, res) => {
    const { device, fileName, localDir, resolution } = req.body ?? {};
    if (!isValidDeviceId(device)) {
      res.status(400).json({ success: false, error: "设备 ID 非法" });
      return;
    }
    if (typeof fileName !== "string" || !SAFE_FILE_NAME_RE.test(fileName)) {
      res.status(400).json({ success: false, error: "录屏文件名非法" });
      return;
    }
    const finalFileName = fileName.toLowerCase().endsWith(".mp4") ? fileName : `${fileName}.mp4`;
    if (!SAFE_FILE_NAME_RE.test(finalFileName)) {
      res.status(400).json({ success: false, error: "录屏文件名非法" });
      return;
    }
    const selectedResolution = typeof resolution === "string" ? resolution : DEFAULT_SCREENRECORD_RESOLUTION;
    if (!SCREENRECORD_RESOLUTION_OPTIONS.has(selectedResolution)) {
      res.status(400).json({ success: false, error: "录屏分辨率非法" });
      return;
    }
    try {
      const targetDevice = typeof device === "string" ? device : undefined;
      const existing = Array.from(activeScreenRecordings.values()).find(
        (item) => (item.device || "all") === (targetDevice || "all")
      );
      if (existing) {
        res.status(409).json({ success: false, error: "当前设备已有录屏任务正在运行" });
        return;
      }

      const outputDir = normalizeSafeLocalDir(localDir);
      const localPath = path.join(outputDir, finalFileName);
      fs.rmSync(localPath, { force: true });
      const devicePath = `/sdcard/${finalFileName}`;
      const resolvedSize = await resolveScreenrecordSize(targetDevice, selectedResolution);
      const screenrecordArgs = ["shell", "screenrecord", "--bit-rate", DEFAULT_SCREENRECORD_BITRATE];
      if (resolvedSize) {
        screenrecordArgs.push("--size", resolvedSize);
      }
      screenrecordArgs.push(devicePath);
      const args = buildAdbArgs(targetDevice, screenrecordArgs);

      const child = spawn("adb", args, { shell: false });
      const sessionId = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const recording = {
        child,
        device: targetDevice,
        devicePath,
        localPath,
        fileName: finalFileName,
        stderr: "",
        stdout: "",
        closed: false,
        closePromise: Promise.resolve(),
      };
      recording.closePromise = new Promise<void>((resolve) => {
        child.stdout.on("data", (data: Buffer) => {
          recording.stdout += data.toString();
        });
        child.stderr.on("data", (data: Buffer) => {
          recording.stderr += data.toString();
        });
        child.on("error", (err) => {
          recording.stderr += err.message;
          recording.closed = true;
          resolve();
        });
        child.on("close", () => {
          recording.closed = true;
          resolve();
        });
      });
      activeScreenRecordings.set(sessionId, recording);
      await waitForRecordingStarted(recording).catch(async (err) => {
        activeScreenRecordings.delete(sessionId);
        await cleanupFailedRecording(recording);
        throw new Error(recording.stderr || err.message || "录屏进程启动失败");
      });

      res.json({
        success: true,
        sessionId,
        fileName: finalFileName,
        devicePath,
        localPath,
        resolution: selectedResolution,
        resolvedSize: resolvedSize || undefined,
      });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || "启动录屏失败" });
    }
  });

  app.post("/api/screenrecord-file/stop", async (req, res) => {
    const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : "";
    const recording = activeScreenRecordings.get(sessionId);
    if (!recording) {
      res.status(404).json({ success: false, error: "未找到正在运行的录屏任务" });
      return;
    }

    try {
      const deviceStopped = await stopDeviceScreenrecord(recording.device);
      if (!deviceStopped) {
        throw new Error("录屏停止超时，设备端 screenrecord 仍在运行，请稍后重试停止。");
      }
      const childClosed = await Promise.race([
        recording.closePromise.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
      ]);
      if (!childClosed) {
        recording.child.kill();
        await delay(500);
      }

      const pullRes = await runAdbStrict(
        recording.device,
        ["pull", recording.devicePath, recording.localPath],
        { timeoutMs: 120000 }
      );
      const localStat = fs.existsSync(recording.localPath) ? fs.statSync(recording.localPath) : null;
      if (!localStat || localStat.size === 0) {
        throw new Error(`录屏文件拉取失败，本地文件不存在或为空: ${recording.localPath}`);
      }
      await runAdbStrict(recording.device, ["shell", "rm", recording.devicePath], {
        timeoutMs: 30000,
      }).catch(() => ({ stdout: "", stderr: "" }));
      activeScreenRecordings.delete(sessionId);

      res.json({
        success: true,
        localPath: recording.localPath,
        stdout: pullRes.stdout,
        stderr: `${recording.stderr || ""}${pullRes.stderr || ""}`,
      });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || "停止录屏失败" });
    }
  });

  app.get("/api/screencap", (req, res) => {
    const device = req.query.device as string;
    if (!isValidDeviceId(device)) {
      res.status(400).send("设备 ID 非法");
      return;
    }

    res.setHeader("Content-Type", "image/png");

    const args = [];
    if (device && device !== "all") {
      args.push("-s", device);
    }
    args.push("exec-out", "screencap", "-p");

    const child = spawn("adb", args);

    child.stdout.pipe(res);

    child.on("error", (err) => {
      console.error("[Screencap] error:", err);
      if (!res.headersSent) {
        res.status(500).send("鎴浘澶辫触");
      }
    });
  });

  app.get("/api/screenrecord", (req, res) => {
    const device = req.query.device as string;
    if (!isValidDeviceId(device)) {
      res.status(400).send("设备 ID 非法");
      return;
    }
    const bitrate = validatePositiveIntegerText(req.query.bitrate, "2000000", 250000, 12000000);

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    const args = [];
    if (device && device !== "all") {
      args.push("-s", device);
    }
    args.push(
      "exec-out",
      "screenrecord",
      "--output-format=h264",
      "--bit-rate",
      bitrate,
      "--time-limit",
      "180",
      "-"
    );

    const child = spawn("adb", args);

    child.stdout.pipe(res);

    req.on("close", () => {
      child.kill("SIGINT");
    });
  });

  app.get("/api/stream", (req, res) => {
    const command = req.query.command as string;
    const device = req.query.device as string;
    const filtersStr = req.query.filters as string;

    if (!isValidDeviceId(device)) {
      res.status(400).json({ success: false, error: "设备 ID 非法" });
      return;
    }
    if (typeof command !== "string" || !/^logcat(?:\s+[-\w.:*]+)*$/.test(command.trim())) {
      res.status(400).json({ success: false, error: "实时流仅支持 logcat 命令" });
      return;
    }

    let filters: string[] = [];
    if (filtersStr) {
      try {
        filters = JSON.parse(filtersStr);
      } catch (e) {
        console.error("[Stream] Failed to parse filters", e);
      }
    }

    console.log(`[Stream] Starting stream for command: ${command}, device: ${device}, filters: ${filters}`);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const args = [];
    if (device && device !== "all") {
      args.push("-s", device);
    }

    const cmdArgs = command.trim().split(/\s+/).filter((arg) => arg.trim() !== "");
    args.push(...cmdArgs);

    console.log(`[Stream] Executing: adb ${args.join(" ")}`);
    const child = spawn("adb", args);

    let isEnded = false;
    let isEnding = false;

    const safeWrite = (data: string) => {
      if (!isEnded) {
        res.write(data);
      }
    };

    const safeEnd = () => {
      if (!isEnded && !isEnding) {
        isEnding = true;
        setTimeout(() => {
          if (!isEnded) {
            isEnded = true;
            res.end();
          }
        }, 5000);
      }
    };

    safeWrite(":" + " ".repeat(2048) + "\n\n");

    const keepAliveInterval = setInterval(() => {
      safeWrite(":\n\n");
    }, 15000);

    child.on("error", (err) => {
      clearInterval(keepAliveInterval);
      console.error("[Stream] Process error:", err);
      safeWrite(`data: ${JSON.stringify({ type: "stderr", data: `鍚姩杩涚▼澶辫触: ${err.message}` })}\n\n`);
      safeWrite(`data: ${JSON.stringify({ type: "close", code: -1 })}\n\n`);
      safeEnd();
    });

    const processLines = (lines: string[], type: "stdout" | "stderr") => {
      if (lines.length === 0) return;

      let filteredLines = lines;
      if (filters.length > 0) {
        filteredLines = lines.filter((line) => filters.every((f) => line.includes(f)));
      }

      const BATCH_SIZE = 50;
      for (let i = 0; i < filteredLines.length; i += BATCH_SIZE) {
        const batch = filteredLines.slice(i, i + BATCH_SIZE);
        if (batch.length > 0) {
          const chunk = batch.join("\n");
          safeWrite(`data: ${JSON.stringify({ type, data: chunk })}\n\n`);
        }
      }
    };

    let stdoutBuffer = "";
    child.stdout.on("data", (data) => {
      stdoutBuffer += data.toString();
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop() || "";
      processLines(lines, "stdout");
    });

    let stderrBuffer = "";
    child.stderr.on("data", (data) => {
      stderrBuffer += data.toString();
      const lines = stderrBuffer.split("\n");
      stderrBuffer = lines.pop() || "";
      processLines(lines, "stderr");
    });

    child.on("close", (code) => {
      console.log(`[Stream] Process closed with code: ${code}`);
      if (stdoutBuffer) processLines([stdoutBuffer], "stdout");
      if (stderrBuffer) processLines([stderrBuffer], "stderr");
      safeWrite(`data: ${JSON.stringify({ type: "close", code })}\n\n`);
      safeEnd();
    });

    req.on("close", () => {
      console.log("[Stream] Client disconnected");
      isEnded = true;
      clearInterval(keepAliveInterval);
      child.kill();
    });
  });

  app.post("/api/connect", async (req, res) => {
    const { address } = req.body;
    if (!isValidAdbConnectAddress(address)) {
      res.status(400).json({ success: false, error: "连接地址非法，请使用 host:port" });
      return;
    }
    try {
      const { stdout, stderr } = await adbManager.executeSafe(`connect ${address.trim()}`);
      res.json({ success: true, stdout, stderr });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || "连接失败" });
    }
  });

  app.post("/api/disconnect", async (req, res) => {
    const { address } = req.body;
    if (!isValidAdbConnectAddress(address)) {
      res.status(400).json({ success: false, error: "断开地址非法，请使用 host:port" });
      return;
    }
    try {
      const { stdout, stderr } = await adbManager.executeSafe(`disconnect ${address.trim()}`);
      res.json({ success: true, stdout, stderr });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e?.message || "断开失败" });
    }
  });

  app.post("/api/models/import-local", async (req, res) => {
    try {
      const sourcePath = findLocalModelFile();
      if (!sourcePath) {
        res.status(404).json({
          success: false,
          error: "未找到模型文件：AIModles/modles.md",
        });
        return;
      }

      const rawText = fs.readFileSync(sourcePath, "utf8");
      const parsed = parseLocalModelFile(rawText);
      res.json({
        success: true,
        models: parsed.models,
        sourcePath,
        skippedBlocks: parsed.skippedBlocks,
      });
    } catch (e: any) {
      res.status(500).json({
        success: false,
        error: e?.message || "导入模型文件失败",
      });
    }
  });

  app.post("/api/startup-monitor/stop", (req, res) => {
    if (!activeStartupLogcat) {
      res.json({ success: true, stopped: false });
      return;
    }
    activeStartupLogcat.stop();
    res.json({ success: true, stopped: true });
  });

  app.post("/api/startup-monitor/deepseek-web", async (req, res) => {
    const body = (req.body ?? {}) as StartupMonitorBody;
    const packageName = body.packageName?.trim() || "";
    const device = body.device?.trim();
    const durationSeconds =
      typeof body.durationSeconds === "number" && Number.isFinite(body.durationSeconds)
        ? Math.min(Math.max(Math.round(body.durationSeconds), 10), 180)
        : 180;

    if (!isNonEmptyString(packageName)) {
      res.status(400).json({ success: false, error: "请先输入待监测包名" });
      return;
    }
    if (!isValidPackageName(packageName)) {
      res.status(400).json({ success: false, error: "包名格式非法" });
      return;
    }
    if (!isValidDeviceId(device)) {
      res.status(400).json({ success: false, error: "设备 ID 非法" });
      return;
    }

    try {
      await adbManager.executeSafe("logcat -c", device);
      const { lines, stderr } = await captureStartupLogcat(durationSeconds, device);
      const normalizedPkg = packageName.toLowerCase();
      const triggerIndexes: number[] = [];

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const lower = line.toLowerCase();
        const packageMatched = lower.includes(normalizedPkg);
        const hasProblem = isErrorLevelLogLine(line) || isRuleIssueLine(line);
        if (hasProblem && packageMatched) {
          triggerIndexes.push(i);
        }
      }

      const { output: issueLogs, ranges } = buildContextLines(lines, triggerIndexes, 50);
      const logsDir = path.join(process.cwd(), "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      const rawFilePath = path.join(logsDir, "startup-monitor.raw.log");
      const issueFilePath = path.join(logsDir, "startup-monitor-issues.txt");
      fs.writeFileSync(rawFilePath, lines.join("\n"), "utf8");
      fs.writeFileSync(issueFilePath, issueLogs.join("\n"), "utf8");

      if (triggerIndexes.length === 0) {
        res.json({
          success: true,
          conclusion: "一、总体风险结论\n本地启动自监测未发现与目标包名相关的问题日志，因此未调用 DeepSeek 网页分析。\n\n二、错误清单\n1. 高风险错误\n未发现\n2. 中风险错误\n未发现\n3. 低风险错误\n未发现\n\n三、建议动作\n1. 保持现有监测\n参考建议：如仍怀疑启动异常，可延长监测时间或在复现问题时重新执行启动自监测。",
          scannedLines: lines.length,
          issueCount: 0,
          contextLineCount: 0,
          rawFilePath,
          issueFilePath,
          stderr,
        });
        return;
      }

      const prompt = buildDeepSeekStartupPrompt({
        packageName,
        issueFilePath,
        totalLines: issueLogs.length,
        issueCount: triggerIndexes.length,
        issueLogs: issueLogs.join("\n"),
      });
      const conclusion = await analyzeWithDeepSeekWeb({ prompt });

      res.json({
        success: true,
        conclusion,
        scannedLines: lines.length,
        issueCount: triggerIndexes.length,
        contextLineCount: issueLogs.length,
        contextRangeCount: ranges.length,
        rawFilePath,
        issueFilePath,
        stderr,
      });
    } catch (e: any) {
      res.status(500).json({
        success: false,
        error: e?.message || "启动自监测失败",
      });
    }
  });

  app.post("/api/ai/log-analyze", async (req, res) => {
    const body = (req.body ?? {}) as AiLogAnalyzeBody;
    const apiKey = body.apiKey?.trim();
    const model = body.model?.trim();
    const rawBaseUrl = body.baseUrl?.trim();
    const apiBase = (rawBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const packageName = body.packageName?.trim() || "";
    const summary = body.summary?.trim() || "";
    const filteredLogs = Array.isArray(body.filteredLogs)
      ? body.filteredLogs.filter((line) => typeof line === "string")
      : [];
    const sampleLogs = Array.isArray(body.sampleLogs)
      ? body.sampleLogs.filter((line) => typeof line === "string").slice(0, 80)
      : [];
    let effectiveLogs: string[] = [];

    if (!isNonEmptyString(apiKey)) {
      res.status(400).json({ success: false, error: "API Key 不能为空" });
      return;
    }
    if (!isNonEmptyString(model)) {
      res.status(400).json({ success: false, error: "模型名称不能为空" });
      return;
    }
    if (packageName && !isValidPackageName(packageName)) {
      res.status(400).json({ success: false, error: "包名格式非法" });
      return;
    }
    const baseUrlValidation = validatePublicApiBaseUrl(apiBase);
    if (!baseUrlValidation.ok) {
      res.status(400).json({ success: false, error: baseUrlValidation.error });
      return;
    }
    try {
      if (filteredLogs.length > 0) {
        effectiveLogs = filteredLogs;
      } else {
        const fetched = await adbManager.executeSafe("logcat -d");
        const allLogs = `${fetched.stdout || ""}\n${fetched.stderr || ""}`
          .split("\n")
          .map((line) => line.trimEnd())
          .filter((line) => line.trim().length > 0);
        effectiveLogs = packageName
          ? allLogs.filter((line) =>
              line.toLowerCase().includes(packageName.toLowerCase())
            )
          : allLogs;
      }

      if (effectiveLogs.length === 0 && sampleLogs.length > 0) {
        effectiveLogs = sampleLogs;
      }
      if (effectiveLogs.length === 0) {
        res.status(400).json({ success: false, error: "日志内容为空，无法分析" });
        return;
      }

      const logsDir = path.join(process.cwd(), "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      const logFilePath = path.join(logsDir, "log.txt");
      fs.writeFileSync(logFilePath, effectiveLogs.join("\n"), "utf8");
      const numberedLogs = effectiveLogs.map(
        (line, idx) => `L${idx + 1}: ${line}`
      );

      const maxChunks = 20;
      const chunkSize = Math.max(1, Math.ceil(numberedLogs.length / maxChunks));
      const chunks: string[] = [];
      for (let i = 0; i < numberedLogs.length; i += chunkSize) {
        chunks.push(numberedLogs.slice(i, i + chunkSize).join("\n"));
      }

      const systemPrompt =
        "你是 Android 日志分析助手。你必须识别所有错误（包括E级日志），并根据影响评估风险。";

      const chunkFindings: string[] = [];
      for (let i = 0; i < chunks.length; i += 1) {
        const userPrompt = [
          `log.txt 总行数: ${effectiveLogs.length}`,
          `目标包名: ${packageName || "未指定"}`,
          `规则分析摘要: ${summary || "无"}`,
          `当前分片: ${i + 1}/${chunks.length}`,
          "日志内容（已带log.txt行号）:",
          chunks[i],
          "",
          "任务：提取本分片中的错误项，必须包含E级日志错误。",
          "输出要求：仅输出错误项，每行一个，格式固定为：",
          "风险=高|中|低 | 类型=... | 行号=Lx或Lx-Ly | 影响=... | 是否影响可用性=是/否 | 合并键=...",
          "规则：",
          "- ANR/崩溃/无响应/致命异常默认高风险",
          "- 仅E级且不影响可用性的错误默认低风险",
          "- 相同类型E级错误请给出相同“合并键”便于汇总合并",
          "除上述格式外，不要输出其他内容。",
        ].join("\n");

        // eslint-disable-next-line no-await-in-loop
        const chunkConclusion = await callAiWithFallback(
          apiBase,
          apiKey,
          model,
          systemPrompt,
          userPrompt
        );
        chunkFindings.push(`分片${i + 1}结论:\n${chunkConclusion}`);
      }

      const mergePrompt = [
        `log.txt 文件路径: ${logFilePath}`,
        `log.txt 总行数: ${effectiveLogs.length}`,
        `目标包名: ${packageName || "未指定"}`,
        `已分析分片数: ${chunks.length}`,
        "以下是每个分片提取到的错误项，请合并为最终报告：",
        chunkFindings.join("\n\n"),
        "",
        "请严格按以下纯文本模板输出，不要使用Markdown符号（不要###、**、```等）：",
        "一、总体风险结论",
        "根据分析，......（2-4句）",
        "",
        "二、错误清单",
        "1. 高风险错误",
        "(1) 错误标题",
        "错误原因：......",
        "风险影响：......",
        "证据：Lx, Ly 或 Lx-Ly",
        "(2) ...",
        "2. 中风险错误",
        "(1) ...",
        "3. 低风险错误",
        "(1) ...",
        "",
        "三、建议动作",
        "1. 标题名称",
        "参考建议：......",
        "2. ...",
        "",
        "硬性要求：",
        "- 必须覆盖E级错误，并解释“是什么错误、有什么影响”。",
        "- 相同类型错误合并，不同类型展开。",
        "- 错误清单按风险等级从高到低排序（高->中->低）。",
        "- 证据只能引用log.txt行号，不要粘贴原始日志。",
        "- 在“建议动作”中，不要出现“建议标题”字样，标题行直接写“序号. 标题名称”。",
        "- 在“建议动作”中，说明行统一使用“参考建议：”。",
      ].join("\n");

      const finalConclusion = await callAiWithFallback(
        apiBase,
        apiKey,
        model,
        systemPrompt,
        mergePrompt
      );

      res.json({
        success: true,
        conclusion: finalConclusion,
        analyzedLines: effectiveLogs.length,
        chunkCount: chunks.length,
        logFilePath,
      });
    } catch (e: any) {
      res.status(500).json({
        success: false,
        error: e?.message || "AI 分析调用失败",
      });
    }
  });
}



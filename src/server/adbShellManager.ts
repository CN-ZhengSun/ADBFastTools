import { spawn } from "child_process";
import { isValidDeviceId } from "./security.js";

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

type ExecuteSafeOptions = {
  timeoutMs?: number;
  maxOutputBytes?: number;
};

function parseAdbCommand(command: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (const char of command) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\" && quote === '"') {
      escaping = true;
      continue;
    }
    if ((char === "'" || char === '"') && !quote) {
      quote = char;
      continue;
    }
    if (quote === char) {
      quote = null;
      continue;
    }
    if (!quote && /\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (quote) {
    throw new Error("命令引号未闭合");
  }
  if (escaping) current += "\\";
  if (current) args.push(current);
  return args;
}

function validateTopLevelCommand(args: string[]) {
  const topLevel = args[0];
  const allowed = new Set([
    "devices",
    "get-serialno",
    "connect",
    "disconnect",
    "pull",
    "push",
    "install",
    "uninstall",
    "reboot",
    "exec-out",
    "shell",
    "logcat",
  ]);
  if (!topLevel || !allowed.has(topLevel)) {
    throw new Error(`不支持的 adb 子命令: ${topLevel || "(空)"}`);
  }
}

export class AdbShellManager {
  public async executeSafe(
    command: string,
    device?: string,
    options: ExecuteSafeOptions = {}
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      if (!isValidDeviceId(device)) {
        reject(new Error("设备 ID 非法"));
        return;
      }

      const args: string[] = [];
      if (device && device !== "all") {
        args.push("-s", device);
      }

      let cmdArgs: string[];
      try {
        cmdArgs = parseAdbCommand(command);
        validateTopLevelCommand(cmdArgs);
      } catch (err) {
        reject(err);
        return;
      }

      args.push(...cmdArgs);
      const child = spawn("adb", args, { shell: false });
      let stdout = "";
      let stderr = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const abortForLimit = () => {
        child.kill();
        finish(() => reject(new Error("ADB 输出过大，已中止命令")));
      };

      const timer = setTimeout(() => {
        child.kill();
        finish(() => reject(new Error(`ADB 命令超时（${timeoutMs}ms）`)));
      }, timeoutMs);

      child.stdout.on("data", (data) => {
        stdoutBytes += data.length;
        if (stdoutBytes + stderrBytes > maxOutputBytes) {
          abortForLimit();
          return;
        }
        stdout += data.toString();
      });
      child.stderr.on("data", (data) => {
        stderrBytes += data.length;
        if (stdoutBytes + stderrBytes > maxOutputBytes) {
          abortForLimit();
          return;
        }
        stderr += data.toString();
      });

      child.on("close", () => finish(() => resolve({ stdout, stderr })));
      child.on("error", (err) => finish(() => reject(err)));
    });
  }
}

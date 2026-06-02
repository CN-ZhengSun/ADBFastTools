import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import WebSocket from "ws";

type CdpMessage = {
  id?: number;
  method?: string;
  params?: unknown;
  result?: any;
  error?: { message?: string };
};

type DeepSeekWebOptions = {
  prompt: string;
  timeoutMs?: number;
};

const DEEPSEEK_URL = "https://chat.deepseek.com/";
const STEP_DELAY_MS = 2000;

function sleep(ms = STEP_DELAY_MS) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findBrowserExecutable(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(os.homedir(), "AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"),
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean) as string[];

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function findAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Unable to allocate browser debug port.")));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

function getJson<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        raw += chunk;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(raw) as T);
        } catch {
          reject(new Error("Browser debug endpoint returned invalid JSON."));
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(3000, () => {
      req.destroy(new Error("Browser debug endpoint timed out."));
    });
  });
}

async function waitForDeepSeekTarget(port: number, timeoutMs: number) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const targets = await getJson<Array<{ url?: string; webSocketDebuggerUrl?: string }>>(
        `http://127.0.0.1:${port}/json/list`
      );
      const target =
        targets.find((item) => item.url?.includes("chat.deepseek.com") && item.webSocketDebuggerUrl) ||
        targets.find((item) => item.webSocketDebuggerUrl);
      if (target?.webSocketDebuggerUrl) return target.webSocketDebuggerUrl;
    } catch {
      // Browser process may still be starting.
    }
    await sleep(500);
  }
  throw new Error("Unable to connect to the DeepSeek browser page.");
}

class CdpClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();

  constructor(private ws: WebSocket) {
    this.ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as CdpMessage;
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || "CDP command failed."));
      } else {
        pending.resolve(message.result);
      }
    });
  }

  send(method: string, params?: Record<string, unknown>) {
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ id, method, params });
    return new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(payload, (err) => {
        if (!err) return;
        this.pending.delete(id);
        reject(err);
      });
    });
  }
}

function connectWebSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

async function evaluate(client: CdpClient, expression: string) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result?.exceptionDetails) {
    throw new Error("Browser script execution failed.");
  }
  return result?.result?.value;
}

function buildFindInputScript() {
  return `
(() => {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const inputs = Array.from(document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')).filter(visible);
  return { ok: inputs.length > 0, count: inputs.length };
})()
`;
}

function buildFillPromptScript(prompt: string) {
  return `
(() => {
  const text = ${JSON.stringify(prompt)};
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const inputs = Array.from(document.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]')).filter(visible);
  const input = inputs[inputs.length - 1];
  if (!input) return { ok: false, error: 'DeepSeek input box was not found. Please sign in on the opened page.' };
  input.focus();
  if (input.tagName === 'TEXTAREA') {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(input, text);
  } else {
    input.textContent = text;
  }
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
})()
`;
}

function buildClickSendScript() {
  return `
(() => {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const buttons = Array.from(document.querySelectorAll('button')).filter((button) => visible(button) && !button.disabled);
  const sendButton =
    buttons.find((button) => /send|发送|提交|arrow-up/i.test([button.innerText, button.title, button.ariaLabel, button.className].join(' '))) ||
    buttons[buttons.length - 1];
  if (!sendButton) return { ok: false, error: 'DeepSeek send button was not found.' };
  sendButton.click();
  return { ok: true };
})()
`;
}

function buildExtractScript() {
  return `
(() => {
  const text = document.body?.innerText || '';
  const marker = '一、总体风险结论';
  const index = text.lastIndexOf(marker);
  if (index < 0) return '';
  return text.slice(index).trim();
})()
`;
}

async function waitForInputBox(client: CdpClient, timeoutMs: number) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const result = await evaluate(client, buildFindInputScript());
    if (result?.ok) return;
    await sleep();
  }
  throw new Error("DeepSeek input box was not found within 180 seconds. Please sign in on the opened page and retry.");
}

export async function analyzeWithDeepSeekWeb(options: DeepSeekWebOptions): Promise<string> {
  const browserPath = findBrowserExecutable();
  if (!browserPath) {
    throw new Error("Chrome or Edge was not found. DeepSeek web automation cannot run.");
  }

  const timeoutMs = options.timeoutMs ?? 300000;
  const port = await findAvailablePort();
  const profileDir = path.join(process.cwd(), "logs", "deepseek-web-profile");
  fs.mkdirSync(profileDir, { recursive: true });

  let child: ChildProcess | null = spawn(
    browserPath,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      DEEPSEEK_URL,
    ],
    { stdio: "ignore", windowsHide: false }
  );

  let ws: WebSocket | null = null;
  try {
    const wsUrl = await waitForDeepSeekTarget(port, 30000);
    await sleep();

    ws = await connectWebSocket(wsUrl);
    const client = new CdpClient(ws);
    await client.send("Runtime.enable");
    await client.send("Page.enable");
    await client.send("Page.bringToFront");
    await sleep();

    await waitForInputBox(client, 180000);
    await sleep();

    const fillResult = await evaluate(client, buildFillPromptScript(options.prompt));
    if (!fillResult?.ok) {
      throw new Error(fillResult?.error || "DeepSeek prompt fill failed.");
    }
    await sleep();

    const sendResult = await evaluate(client, buildClickSendScript());
    if (!sendResult?.ok) {
      throw new Error(sendResult?.error || "DeepSeek submit failed.");
    }
    await sleep();

    const startedAt = Date.now();
    let lastText = "";
    let stableSince = 0;
    while (Date.now() - startedAt < timeoutMs) {
      const text = String((await evaluate(client, buildExtractScript())) || "");
      if (text.length > 0) {
        if (text === lastText) {
          stableSince += 1;
        } else {
          stableSince = 0;
          lastText = text;
        }
        if (stableSince >= 5 && /三、建议动作/.test(text)) {
          return text;
        }
      }
      await sleep();
    }

    if (lastText) return lastText;
    throw new Error("DeepSeek web analysis timed out without a valid result.");
  } finally {
    ws?.close();
    child?.kill();
    child = null;
  }
}

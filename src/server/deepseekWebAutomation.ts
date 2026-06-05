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

type CookieLike = {
  name?: string;
  value?: string;
  domain?: string;
  path?: string;
  expires?: number;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
};

const DEEPSEEK_URL = "https://chat.deepseek.com/";
const STEP_DELAY_MS = 2000;
const SEND_BUTTON_XPATH = '//*[@id="root"]/div/div[2]/div[1]/div[1]/div[2]/div[2]/div[1]';
const BROWSER_WIDTH = 1920;
const BROWSER_HEIGHT = 1080;

function sleep(ms = STEP_DELAY_MS) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldShowDeepSeekBrowser() {
  return process.env.ADB_FAST_TOOLS_DEEPSEEK_VISIBLE === "1";
}

function getDeepSeekSessionPaths() {
  const appData =
    process.env.APPDATA ||
    (process.platform === "win32"
      ? path.join(os.homedir(), "AppData", "Roaming")
      : path.join(os.homedir(), ".config"));
  const sessionRoot =
    process.env.ADB_FAST_TOOLS_DEEPSEEK_SESSION_DIR ||
    path.join(appData, "ADB Fast Tools", "deepseek-web");
  const profileDir =
    process.env.ADB_FAST_TOOLS_DEEPSEEK_PROFILE_DIR ||
    path.join(sessionRoot, "profile");
  const cookieFilePath =
    process.env.ADB_FAST_TOOLS_DEEPSEEK_COOKIE_FILE ||
    path.join(sessionRoot, "deepseek-cookies.json");
  return { sessionRoot, profileDir, cookieFilePath };
}

function normalizeSameSite(value: unknown): "Strict" | "Lax" | "None" | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.toLowerCase();
  if (normalized.includes("strict")) return "Strict";
  if (normalized.includes("lax")) return "Lax";
  if (normalized.includes("none") || normalized.includes("no_restriction")) return "None";
  return undefined;
}

function readCookieFile(cookieFilePath: string) {
  if (!fs.existsSync(cookieFilePath)) return [];
  const raw = fs.readFileSync(cookieFilePath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  const source = Array.isArray(parsed) ? parsed : (parsed as { cookies?: unknown[] })?.cookies;
  if (!Array.isArray(source)) return [];

  return source
    .map((cookie: CookieLike) => {
      if (!cookie?.name || cookie.value === undefined) return null;
      const expires = cookie.expires ?? cookie.expirationDate;
      return {
        name: String(cookie.name),
        value: String(cookie.value),
        domain: cookie.domain || ".deepseek.com",
        path: cookie.path || "/",
        expires: typeof expires === "number" && expires > 0 ? expires : undefined,
        httpOnly: Boolean(cookie.httpOnly),
        secure: cookie.secure !== false,
        sameSite: normalizeSameSite(cookie.sameSite),
      };
    })
    .filter(Boolean);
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
  const deepSeekSendXPath = ${JSON.stringify(SEND_BUTTON_XPATH)};
  const visible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const getTargetRect = (target, source) => {
    if (!target || !visible(target)) return null;
    target.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = target.getBoundingClientRect();
    return {
      ok: true,
      source,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      width: rect.width,
      height: rect.height
    };
  };

  const xpathTarget = document.evaluate(
    deepSeekSendXPath,
    document,
    null,
    XPathResult.FIRST_ORDERED_NODE_TYPE,
    null
  ).singleNodeValue;
  const xpathResult = getTargetRect(xpathTarget, 'xpath');
  if (xpathResult) return xpathResult;

  const deepSeekButtons = Array.from(
    document.querySelectorAll('div[role="button"].ds-button.ds-button--primary.ds-button--circle')
  ).filter(visible);
  const deepSeekSendButton = deepSeekButtons[deepSeekButtons.length - 1];
  const deepSeekButtonResult = getTargetRect(deepSeekSendButton, 'deepseek-primary-circle');
  if (deepSeekButtonResult) return deepSeekButtonResult;

  const candidates = Array.from(document.querySelectorAll('button,[role="button"],[aria-label],svg,path,div'));
  const sendTarget = candidates.find((el) => {
    const text = [el.innerText, el.title, el.ariaLabel, el.className, el.getAttribute?.('data-testid')]
      .filter(Boolean)
      .join(' ');
    return visible(el) && /send|submit|arrow-up|ds-button--primary|ds-button--circle|\\u53d1\\u9001|\\u63d0\\u4ea4/i.test(text);
  });
  const sendResult = getTargetRect(sendTarget, 'selector');
  if (sendResult) return sendResult;

  return { ok: false, error: 'DeepSeek send button was not found. XPath target is missing or hidden.' };
})()
`;
}

function buildFindDeepThinkingToggleScript() {
  return `
(() => {
  const visible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const getTargetRect = (target, source, alreadyEnabled = false) => {
    if (!target || !visible(target)) return null;
    if (alreadyEnabled) return { ok: true, alreadyEnabled: true, source };
    target.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = target.getBoundingClientRect();
    return {
      ok: true,
      alreadyEnabled: false,
      source,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      width: rect.width,
      height: rect.height
    };
  };

  const toggles = Array.from(document.querySelectorAll('div[tabindex][aria-pressed],div.ds-toggle-button'));
  const target = toggles.find((el) => visible(el) && /\\u6df1\\u5ea6\\u601d\\u8003/.test(el.innerText || ''));
  if (!target) return { ok: false, missing: true };
  const pressed = target.getAttribute('aria-pressed') === 'true';
  return getTargetRect(target, 'deep-thinking-toggle', pressed);
})()
`;
}

function buildExtractScript() {
  return `
(() => {
  const text = document.body?.innerText || '';
  const marker = '\\u4e00\\u3001\\u603b\\u4f53\\u98ce\\u9669\\u7ed3\\u8bba';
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

async function dispatchMouseClick(client: CdpClient, x: number, y: number) {
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
  });
  await sleep(200);
  await client.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
  await sleep(200);
  await client.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
}

async function configureBrowserViewport(client: CdpClient) {
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: BROWSER_WIDTH,
    height: BROWSER_HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await client.send("Page.setViewport", {
    viewport: {
      x: 0,
      y: 0,
      width: BROWSER_WIDTH,
      height: BROWSER_HEIGHT,
      scale: 1,
    },
  }).catch(() => undefined);
}

async function importDeepSeekCookies(client: CdpClient, cookieFilePath: string) {
  const cookies = readCookieFile(cookieFilePath);
  if (cookies.length === 0) return 0;
  await client.send("Network.enable");
  await client.send("Network.setCookies", { cookies });
  await client.send("Page.navigate", { url: DEEPSEEK_URL });
  await sleep();
  return cookies.length;
}

async function exportDeepSeekCookies(client: CdpClient, cookieFilePath: string) {
  await client.send("Network.enable");
  const result = await client.send("Network.getAllCookies");
  const cookies = Array.isArray(result?.cookies)
    ? result.cookies.filter((cookie: CookieLike) => {
        const domain = cookie.domain || "";
        return domain.includes("deepseek.com");
      })
    : [];
  if (cookies.length === 0) return 0;
  fs.mkdirSync(path.dirname(cookieFilePath), { recursive: true });
  fs.writeFileSync(cookieFilePath, JSON.stringify({ cookies }, null, 2), "utf8");
  return cookies.length;
}

export async function analyzeWithDeepSeekWeb(options: DeepSeekWebOptions): Promise<string> {
  const browserPath = findBrowserExecutable();
  if (!browserPath) {
    throw new Error("Chrome or Edge was not found. DeepSeek web automation cannot run.");
  }

  const timeoutMs = options.timeoutMs ?? 300000;
  const port = await findAvailablePort();
  const { sessionRoot, profileDir, cookieFilePath } = getDeepSeekSessionPaths();
  const showBrowser = shouldShowDeepSeekBrowser();
  fs.mkdirSync(sessionRoot, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });

  const browserArgs = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    `--window-size=${BROWSER_WIDTH},${BROWSER_HEIGHT}`,
    DEEPSEEK_URL,
  ];
  if (showBrowser) {
    browserArgs.splice(browserArgs.length - 1, 0, "--start-maximized");
  } else {
    browserArgs.splice(
      browserArgs.length - 1,
      0,
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
    );
  }

  let child: ChildProcess | null = spawn(
    browserPath,
    browserArgs,
    { stdio: "ignore", windowsHide: true }
  );

  let ws: WebSocket | null = null;
  let client: CdpClient | null = null;
  try {
    const wsUrl = await waitForDeepSeekTarget(port, 30000);
    await sleep();

    ws = await connectWebSocket(wsUrl);
    client = new CdpClient(ws);
    await client.send("Runtime.enable");
    await client.send("Page.enable");
    await configureBrowserViewport(client);
    await client.send("Page.bringToFront");
    await sleep();

    await importDeepSeekCookies(client, cookieFilePath);
    await sleep();

    await waitForInputBox(client, 180000);
    await sleep();

    const fillResult = await evaluate(client, buildFillPromptScript(options.prompt));
    if (!fillResult?.ok) {
      throw new Error(fillResult?.error || "DeepSeek prompt fill failed.");
    }
    await sleep();

    const deepThinkingToggle = await evaluate(client, buildFindDeepThinkingToggleScript());
    if (deepThinkingToggle?.ok && !deepThinkingToggle.alreadyEnabled) {
      await dispatchMouseClick(client, Number(deepThinkingToggle.x), Number(deepThinkingToggle.y));
      await sleep();
    }

    const previousResultText = String((await evaluate(client, buildExtractScript())) || "");
    const sendResult = await evaluate(client, buildClickSendScript());
    if (!sendResult?.ok) {
      throw new Error(sendResult?.error || "DeepSeek submit failed.");
    }
    await dispatchMouseClick(client, Number(sendResult.x), Number(sendResult.y));
    await sleep();

    const startedAt = Date.now();
    let lastText = "";
    let stableSince = 0;
    while (Date.now() - startedAt < timeoutMs) {
      const text = String((await evaluate(client, buildExtractScript())) || "");
      if (text.length > 0 && text !== previousResultText) {
        if (text === lastText) {
          stableSince += 1;
        } else {
          stableSince = 0;
          lastText = text;
        }
        if (stableSince >= 3 && text.includes("\u4e09\u3001\u5efa\u8bae\u52a8\u4f5c")) {
          return text;
        }
      }
      await sleep();
    }

    if (lastText) return lastText;
    throw new Error("DeepSeek web analysis timed out without a valid result.");
  } finally {
    if (client) {
      try {
        await exportDeepSeekCookies(client, cookieFilePath);
      } catch {
        // Cookie export is best-effort; analysis result should not be masked by it.
      }
    }
    ws?.close();
    child?.kill();
    child = null;
  }
}

import { spawn } from "child_process";
import fs from "fs";
import path from "path";
const SCREENSHOT_REDIRECT_RE = /^exec-out\s+screencap\s+-p\s*>\s*(?:"([^"]+)"|'([^']+)'|(.+))$/i;
function parseScreenshotRedirectPath(command) {
    const match = command.trim().match(SCREENSHOT_REDIRECT_RE);
    if (!match)
        return null;
    const rawPath = (match[1] || match[2] || match[3] || "").trim();
    if (!rawPath)
        return null;
    return path.resolve(rawPath);
}
function runScreencapToFile(device, outputPath) {
    return new Promise((resolve, reject) => {
        const args = [];
        if (device && device !== "all") {
            args.push("-s", device);
        }
        args.push("exec-out", "screencap", "-p");
        const child = spawn("adb", args, { shell: false });
        const chunks = [];
        let stderr = "";
        child.stdout.on("data", (data) => chunks.push(data));
        child.stderr.on("data", (data) => {
            stderr += data.toString();
        });
        child.on("error", (err) => reject(err));
        child.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(stderr || `adb 杩涚▼閫€鍑猴紝閫€鍑虹爜 ${code}`));
                return;
            }
            const buffer = Buffer.concat(chunks);
            if (buffer.length === 0) {
                reject(new Error("鎴浘杈撳嚭涓虹┖"));
                return;
            }
            fs.mkdirSync(path.dirname(outputPath), { recursive: true });
            fs.writeFileSync(outputPath, buffer);
            resolve();
        });
    });
}
function validateExecuteCommand(command) {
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
    const isScreenshotRedirect = Boolean(parseScreenshotRedirectPath(normalized));
    if (!isScreenshotRedirect && /[<>|]/.test(normalized)) {
        return { ok: false, error: "execute 接口不支持 shell 重定向或管道符" };
    }
    return { ok: true, command: normalized };
}
function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
}
async function callAiWithFallback(apiBase, apiKey, model, systemPrompt, userPrompt) {
    const parseJsonLike = (rawText) => {
        if (!rawText.trim())
            return {};
        try {
            return JSON.parse(rawText);
        }
        catch {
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
    const chatPayload = parseJsonLike(chatRaw);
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
        const responsesPayload = parseJsonLike(responsesRaw);
        if (!responsesRes.ok) {
            const message = responsesPayload?.error?.message ||
                chatPayload?.error?.message ||
                `AI 请求失败 (HTTP ${responsesRes.status})`;
            throw new Error(message);
        }
        const outputText = responsesPayload?.output_text ||
            responsesPayload?.output?.[0]?.content?.[0]?.text;
        if (!isNonEmptyString(outputText)) {
            throw new Error("AI 返回为空");
        }
        return outputText;
    }
    const message = chatPayload?.error?.message ||
        `AI 请求失败 (HTTP ${chatResponse.status})`;
    throw new Error(message);
}
export function registerAdbRoutes(app, adbManager) {
    const deviceInfoCache = new Map();
    const getStatusLabel = (state) => {
        const normalized = (state || "").toLowerCase();
        if (normalized === "device")
            return "ONLINE";
        if (normalized === "offline")
            return "OFFLINE";
        if (normalized === "unauthorized")
            return "UNAUTHORIZED";
        if (normalized === "recovery")
            return "RECOVERY";
        if (!normalized)
            return "UNKNOWN";
        return normalized.toUpperCase();
    };
    const buildDisplayName = (row) => {
        const name = row.name || "Unknown Device";
        const version = row.androidVersion || "?";
        const api = row.apiLevel || "?";
        return `${name} Android ${version}, API ${api} [${row.statusLabel}]`;
    };
    const fetchDeviceMeta = async (deviceId) => {
        const manufacturerRes = await adbManager.executeSafe("shell getprop ro.product.manufacturer", deviceId);
        const modelRes = await adbManager.executeSafe("shell getprop ro.product.model", deviceId);
        const versionRes = await adbManager.executeSafe("shell getprop ro.build.version.release", deviceId);
        const apiRes = await adbManager.executeSafe("shell getprop ro.build.version.sdk", deviceId);
        const manufacturer = (manufacturerRes.stdout || "").trim();
        const model = (modelRes.stdout || "").trim();
        const name = `${manufacturer} ${model}`.trim() || manufacturer || model || "Unknown Device";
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
            const devices = await Promise.all(baseRows.map(async (row) => {
                const statusLabel = getStatusLabel(row.state);
                let meta = deviceInfoCache.get(row.id);
                if (row.state === "device") {
                    try {
                        meta = await fetchDeviceMeta(row.id);
                        deviceInfoCache.set(row.id, meta);
                    }
                    catch {
                        // Keep previous cache when metadata query fails.
                    }
                }
                const hydrated = {
                    ...row,
                    name: meta?.name || "Unknown Device",
                    androidVersion: meta?.androidVersion || "?",
                    apiLevel: meta?.apiLevel || "?",
                    statusLabel,
                };
                hydrated.displayName = buildDisplayName(hydrated);
                return hydrated;
            }));
            res.json({ success: true, devices, error: stderr });
        }
        catch (e) {
            res.status(500).json({ success: false, error: e.message || "鑾峰彇璁惧鍒楄〃澶辫触" });
        }
    });
    app.post("/api/execute", async (req, res) => {
        const { command, device } = req.body ?? {};
        const validated = validateExecuteCommand(command);
        if (!validated.ok) {
            const message = validated.error;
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
            }
            catch (e) {
                res.status(500).json({ success: false, error: e.message || "淇濆瓨鎴浘澶辫触" });
            }
            return;
        }
        try {
            const { stdout, stderr } = await adbManager.executeSafe(validated.command, device);
            res.json({ success: true, stdout, stderr });
        }
        catch (e) {
            res.status(500).json({ success: false, error: e.message || "鍛戒护鎵ц澶辫触" });
        }
    });
    app.get("/api/screencap", (req, res) => {
        const device = req.query.device;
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
        const device = req.query.device;
        const bitrate = req.query.bitrate || "2000000";
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Connection", "keep-alive");
        const args = [];
        if (device && device !== "all") {
            args.push("-s", device);
        }
        args.push("exec-out", "screenrecord", "--output-format=h264", "--bit-rate", bitrate, "--time-limit", "180", "-");
        const child = spawn("adb", args);
        child.stdout.pipe(res);
        req.on("close", () => {
            child.kill("SIGINT");
        });
    });
    app.get("/api/stream", (req, res) => {
        const command = req.query.command;
        const device = req.query.device;
        const filtersStr = req.query.filters;
        let filters = [];
        if (filtersStr) {
            try {
                filters = JSON.parse(filtersStr);
            }
            catch (e) {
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
        const cmdArgs = command.split(" ").filter((arg) => arg.trim() !== "");
        args.push(...cmdArgs);
        console.log(`[Stream] Executing: adb ${args.join(" ")}`);
        const child = spawn("adb", args);
        let isEnded = false;
        let isEnding = false;
        const safeWrite = (data) => {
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
        const processLines = (lines, type) => {
            if (lines.length === 0)
                return;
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
            if (stdoutBuffer)
                processLines([stdoutBuffer], "stdout");
            if (stderrBuffer)
                processLines([stderrBuffer], "stderr");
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
        const { stdout, stderr } = await adbManager.executeSafe(`connect ${address}`);
        res.json({ stdout, stderr });
    });
    app.post("/api/disconnect", async (req, res) => {
        const { address } = req.body;
        const { stdout, stderr } = await adbManager.executeSafe(`disconnect ${address}`);
        res.json({ stdout, stderr });
    });
    app.post("/api/ai/log-analyze", async (req, res) => {
        const body = (req.body ?? {});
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
        let effectiveLogs = [];
        if (!isNonEmptyString(apiKey)) {
            res.status(400).json({ success: false, error: "API Key 不能为空" });
            return;
        }
        if (!isNonEmptyString(model)) {
            res.status(400).json({ success: false, error: "模型名称不能为空" });
            return;
        }
        try {
            if (filteredLogs.length > 0) {
                effectiveLogs = filteredLogs;
            }
            else {
                const fetched = await adbManager.executeSafe("logcat -d");
                const allLogs = `${fetched.stdout || ""}\n${fetched.stderr || ""}`
                    .split("\n")
                    .map((line) => line.trimEnd())
                    .filter((line) => line.trim().length > 0);
                effectiveLogs = packageName
                    ? allLogs.filter((line) => line.toLowerCase().includes(packageName.toLowerCase()))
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
            const numberedLogs = effectiveLogs.map((line, idx) => `L${idx + 1}: ${line}`);
            const maxChunks = 20;
            const chunkSize = Math.max(1, Math.ceil(numberedLogs.length / maxChunks));
            const chunks = [];
            for (let i = 0; i < numberedLogs.length; i += chunkSize) {
                chunks.push(numberedLogs.slice(i, i + chunkSize).join("\n"));
            }
            const systemPrompt = "你是 Android 日志分析助手。你必须识别所有错误（包括E级日志），并根据影响评估风险。";
            const chunkFindings = [];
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
                const chunkConclusion = await callAiWithFallback(apiBase, apiKey, model, systemPrompt, userPrompt);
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
            const finalConclusion = await callAiWithFallback(apiBase, apiKey, model, systemPrompt, mergePrompt);
            res.json({
                success: true,
                conclusion: finalConclusion,
                analyzedLines: effectiveLogs.length,
                chunkCount: chunks.length,
                logFilePath,
            });
        }
        catch (e) {
            res.status(500).json({
                success: false,
                error: e?.message || "AI 分析调用失败",
            });
        }
    });
}

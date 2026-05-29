import { spawn } from "child_process";
export class AdbShellManager {
    async executeSafe(command, device) {
        return new Promise((resolve) => {
            const args = [];
            if (device && device !== "all") {
                args.push("-s", device);
            }
            // Split command by spaces while keeping quoted segments.
            const cmdArgs = command
                .match(/(?:[^\s"]+|"[^"]*")+/g)
                ?.map((s) => s.replace(/(^"|"$)/g, "")) || [];
            args.push(...cmdArgs);
            const child = spawn("adb", args, { shell: false });
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (data) => {
                stdout += data.toString();
            });
            child.stderr.on("data", (data) => {
                stderr += data.toString();
            });
            child.on("close", () => resolve({ stdout, stderr }));
            child.on("error", (err) => resolve({ stdout: "", stderr: err.message }));
        });
    }
}

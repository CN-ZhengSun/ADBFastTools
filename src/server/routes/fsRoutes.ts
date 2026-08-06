import { exec } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import type { Express } from "express";

export function registerFsRoutes(app: Express) {
  app.get("/api/fs/list", (req, res) => {
    try {
      const targetPath = (req.query.path as string) || os.homedir();
      if (typeof targetPath !== "string" || targetPath.length > 4096 || /[\u0000-\u001f]/.test(targetPath)) {
        res.status(400).json({ success: false, error: "路径非法" });
        return;
      }
      const resolvedPath = path.resolve(targetPath);
      const items = fs.readdirSync(resolvedPath, { withFileTypes: true });

      const result = items
        .map((item: any) => ({
          name: item.name,
          isDirectory: item.isDirectory(),
          path: path.join(resolvedPath, item.name),
        }))
        .sort((a: any, b: any) => {
          if (a.isDirectory && !b.isDirectory) return -1;
          if (!a.isDirectory && b.isDirectory) return 1;
          return a.name.localeCompare(b.name);
        });

      res.json({ path: resolvedPath, items: result, parent: path.dirname(resolvedPath) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/fs/pick", (req, res) => {
    const type = req.query.type as string; // 'file' or 'directory'
    if (type !== "file" && type !== "directory") {
      res.status(400).json({ success: false, error: "选择器类型非法" });
      return;
    }
    const platform = os.platform();

    if (platform === "win32") {
      const pyScript =
        type === "directory"
          ? "import ctypes, base64; ctypes.windll.user32.SetProcessDPIAware(); import tkinter as tk; from tkinter import filedialog; root = tk.Tk(); root.withdraw(); root.attributes('-topmost', True); path = filedialog.askdirectory(); print(base64.b64encode(path.encode('utf-8')).decode('utf-8') if path else '')"
          : "import ctypes, base64; ctypes.windll.user32.SetProcessDPIAware(); import tkinter as tk; from tkinter import filedialog; root = tk.Tk(); root.withdraw(); root.attributes('-topmost', True); path = filedialog.askopenfilename(); print(base64.b64encode(path.encode('utf-8')).decode('utf-8') if path else '')";

      const psCmd =
        type === "directory"
          ? `powershell -NoProfile -ExecutionPolicy Bypass -STA -Command "Add-Type -AssemblyName System.windows.forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; [void]$f.ShowDialog(); if ($f.SelectedPath) { [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($f.SelectedPath)) }"`
          : `powershell -NoProfile -ExecutionPolicy Bypass -STA -Command "Add-Type -AssemblyName System.windows.forms; $f = New-Object System.Windows.Forms.OpenFileDialog; [void]$f.ShowDialog(); if ($f.FileName) { [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($f.FileName)) }"`;

      exec(`python -c "${pyScript}"`, (pyErr, pyStdout, pyStderr) => {
        if (!pyErr) {
          const b64 = pyStdout.trim();
          const decodedPath = b64 ? Buffer.from(b64, "base64").toString("utf-8") : "";
          return res.json({ path: decodedPath });
        }

        exec(psCmd, (psErr, psStdout, psStderr) => {
          if (psErr) {
            res.status(500).json({
              error: `Python failed: ${pyStderr || pyErr.message}\nPowerShell failed: ${psStderr || psErr.message}`,
            });
          } else {
            const b64 = psStdout.trim();
            const decodedPath = b64 ? Buffer.from(b64, "base64").toString("utf-8") : "";
            res.json({ path: decodedPath });
          }
        });
      });
    } else if (platform === "darwin") {
      const cmd =
        type === "directory"
          ? `osascript -e 'tell application (path to frontmost application as text) to set myFolder to choose folder' -e 'POSIX path of myFolder'`
          : `osascript -e 'tell application (path to frontmost application as text) to set myFile to choose file' -e 'POSIX path of myFile'`;
      exec(cmd, (error, stdout, stderr) => {
        if (error && stderr) res.status(500).json({ error: stderr });
        else res.json({ path: stdout.trim() });
      });
    } else {
      const cmd = type === "directory" ? `zenity --file-selection --directory` : `zenity --file-selection`;
      exec(cmd, (error, stdout, stderr) => {
        if (error && stderr) res.status(500).json({ error: stderr });
        else res.json({ path: stdout.trim() });
      });
    }
  });
}

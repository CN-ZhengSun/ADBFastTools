
import React, { useEffect, useRef, useState } from 'react';
import { Smartphone, Play, ChevronLeft, Circle, Square, Power, Volume2, Volume1, Send, Folder, Package } from 'lucide-react';
import { Button, Input, PathInput } from './ui/controls';
import { PackageBrowser, DeviceFileBrowser } from './browsers';
import { ExecuteCommandFn, AddLogFn, StartStreamFn } from '../types/adb';
import { useScreenStream } from '../hooks/useScreenStream';
import { useDeviceInput } from '../hooks/useDeviceInput';
import { analyzeLogs, LogAnalysisReport } from '../utils/logAnalysis';
import { analyzeLogsWithAi, importLocalModelConfigs, runDeepSeekStartupMonitor, stopStartupMonitor } from '../services/adbApi';
import { AiModelConfig } from '../types/ai';

export function ScreenMirror({ selectedDevice, isCasting, bitrate, addLog, showToast }: { selectedDevice: string; isCasting: boolean; bitrate: string; addLog: AddLogFn; showToast: (msg: string) => void }) {
  const { videoRef, deviceSize } = useScreenStream({ isCasting, selectedDevice, bitrate });
  const { inputText, setInputText, executeControl, handlePointerDown, handlePointerUp, handlePointerLeave } = useDeviceInput({ selectedDevice, addLog, showToast, deviceSize, videoRef });

  return (
    <div className="flex flex-col h-full bg-zinc-950">
      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 flex items-center justify-center bg-black relative overflow-hidden">
          <video ref={videoRef} autoPlay muted playsInline onPointerDown={handlePointerDown} onPointerUp={handlePointerUp} onPointerLeave={handlePointerLeave} onContextMenu={(e) => e.preventDefault()} style={{ touchAction: 'none' }} className={`max-w-full max-h-full object-contain ${!isCasting ? 'hidden' : ''} ${isCasting ? 'cursor-pointer' : ''}`} />
          {!isCasting && (
            <div className="text-zinc-600 text-sm flex flex-col items-center gap-2">
              <Smartphone className="w-8 h-8 opacity-50" />
              <span>点击右上角“开始”按钮启动投屏</span>
            </div>
          )}
        </div>
        {isCasting && (
          <div className="w-14 bg-zinc-900 border-l border-zinc-800 flex flex-col items-center py-4 gap-3 shrink-0 overflow-y-auto">
            <button onClick={() => executeControl('keyevent', { keycode: 4 }, '返回')} className="p-2 hover:bg-zinc-700 rounded-lg text-zinc-300 transition-colors" title="Back"><ChevronLeft className="w-5 h-5" /></button>
            <button onClick={() => executeControl('keyevent', { keycode: 3 }, '主页')} className="p-2 hover:bg-zinc-700 rounded-lg text-zinc-300 transition-colors" title="Home"><Circle className="w-5 h-5" /></button>
            <button onClick={() => executeControl('keyevent', { keycode: 187 }, '最近任务')} className="p-2 hover:bg-zinc-700 rounded-lg text-zinc-300 transition-colors" title="Recent"><Square className="w-5 h-5" /></button>
            <div className="w-8 h-px bg-zinc-700 my-1 shrink-0"></div>
            <button onClick={() => executeControl('keyevent', { keycode: 26 }, '电源')} className="p-2 hover:bg-zinc-700 rounded-lg text-zinc-300 transition-colors" title="Power"><Power className="w-5 h-5" /></button>
            <button onClick={() => executeControl('keyevent', { keycode: 24 }, '音量 +')} className="p-2 hover:bg-zinc-700 rounded-lg text-zinc-300 transition-colors" title="Volume +"><Volume2 className="w-5 h-5" /></button>
            <button onClick={() => executeControl('keyevent', { keycode: 25 }, '音量 -')} className="p-2 hover:bg-zinc-700 rounded-lg text-zinc-300 transition-colors" title="Volume -"><Volume1 className="w-5 h-5" /></button>
          </div>
        )}
      </div>
      {isCasting && (
        <div className="h-14 bg-zinc-900 border-t border-zinc-800 flex items-center px-3 gap-2 shrink-0">
          <input type="text" value={inputText} onChange={(e) => setInputText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && inputText) { executeControl('text', { text: inputText }, `输入: ${inputText}`); setInputText(''); } }} placeholder="输入文本" className="flex-1 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 min-w-0" />
          <button onClick={() => { if (inputText) { executeControl('text', { text: inputText }, `输入: ${inputText}`); setInputText(''); } }} className="p-1.5 px-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors shrink-0 flex items-center gap-1.5 text-sm font-medium" title="发送文本"><Send className="w-4 h-4" /> 发送</button>
        </div>
      )}
    </div>
  );
}

export function DeviceTab({ executeCommand, addLog }: { executeCommand: ExecuteCommandFn; addLog: AddLogFn }) {
  const handleGetFullInfo = async () => {
    addLog('> 正在获取完整设备信息...');
    try {
      const brandRes = await executeCommand('shell getprop ro.product.brand', undefined, true);
      const modelRes = await executeCommand('shell getprop ro.product.model', undefined, true);
      const releaseRes = await executeCommand('shell getprop ro.build.version.release', undefined, true);
      const sdkRes = await executeCommand('shell getprop ro.build.version.sdk', undefined, true);
      const sizeRes = await executeCommand('shell wm size', undefined, true);
      const brand = brandRes.stdout?.trim() || '未知';
      const model = modelRes.stdout?.trim() || '未知';
      const release = releaseRes.stdout?.trim() || '未知';
      const sdk = sdkRes.stdout?.trim() || '未知';
      const match = sizeRes.stdout?.match(/(\d+x\d+)/);
      addLog(`品牌: ${brand}  型号: ${model}  系统: Android ${release} (SDK ${sdk})  分辨率: ${match?.[1] || '未知'}`);
    } catch {
      addLog('获取完整设备信息失败');
    }
  };

  const hasFailureSignal = (text: string) =>
    /(error|failed|unknown|not found|denied|exception|securityexception|invalid)/i.test(text);

  const handleShutdownDevice = async () => {
    addLog('> 正在执行设备关机...');

    try {
      const step1 = await executeCommand('reboot -p', undefined, true);
      const step1Output = `${step1.stdout || ''}\n${step1.stderr || ''}`.trim();
      if (!step1Output || !hasFailureSignal(step1Output)) {
        addLog('已发送关机指令：adb reboot -p');
        return;
      }
      addLog(`关机策略1失败：${step1Output}`);
    } catch (e: any) {
      addLog(`关机策略1异常：${e.message}`);
    }

    try {
      const step2 = await executeCommand('shell cmd power shutdown', undefined, true);
      const step2Output = `${step2.stdout || ''}\n${step2.stderr || ''}`.trim();
      if (!step2Output || !hasFailureSignal(step2Output)) {
        addLog('已发送关机指令：adb shell cmd power shutdown');
        return;
      }
      addLog(`关机策略2失败：${step2Output}`);
    } catch (e: any) {
      addLog(`关机策略2异常：${e.message}`);
    }

    try {
      const step3 = await executeCommand(
        'shell am broadcast -a android.intent.action.ACTION_REQUEST_SHUTDOWN --ez KEY_CONFIRM true --user 0',
        undefined,
        true
      );
      const step3Output = `${step3.stdout || ''}\n${step3.stderr || ''}`.trim();
      if (step3Output) {
        addLog(step3Output);
      }
      addLog('已发送关机广播（部分厂商系统可能忽略该广播）。');
    } catch (e: any) {
      addLog(`关机策略3异常：${e.message}`);
      addLog('设备关机失败：当前 ROM 可能限制 ADB 关机权限。');
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
        <h3 className="text-sm font-medium text-zinc-400 mb-3">设备信息</h3>
        <div className="grid grid-cols-2 gap-3">
          <Button onClick={handleGetFullInfo} variant="primary">获取完整设备信息</Button>
          <Button onClick={() => executeCommand('shell getprop')}>获取全部属性</Button>
          <Button onClick={() => executeCommand('shell dumpsys battery')}>电池状态</Button>
          <Button onClick={() => executeCommand('shell cat /proc/cpuinfo')}>CPU 信息</Button>
          <Button onClick={() => executeCommand('shell cat /proc/meminfo')}>内存信息</Button>
          <Button onClick={() => executeCommand('shell df -h')}>存储信息</Button>
          <Button onClick={() => executeCommand('get-serialno')}>序列号</Button>
        </div>
      </section>

      <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
        <h3 className="text-sm font-medium text-zinc-400 mb-3">设备操作</h3>
        <div className="grid grid-cols-2 gap-3">
          <Button onClick={() => executeCommand('reboot')} variant="danger">设备重启</Button>
          <Button onClick={() => executeCommand('reboot bootloader')} variant="danger">重启到引导加载模式</Button>
          <Button onClick={() => executeCommand('reboot recovery')} variant="danger">重启到恢复模式</Button>
          <Button onClick={handleShutdownDevice} variant="danger">设备关机</Button>
        </div>
      </section>
    </div>
  );
}
export function FileTab({ executeCommand }: { executeCommand: ExecuteCommandFn }) {
  const [pullDevice, setPullDevice] = useState('/sdcard/');
  const [pullLocal, setPullLocal] = useState('./');
  const [pushLocal, setPushLocal] = useState('./file.txt');
  const [pushDevice, setPushDevice] = useState('/sdcard/');
  const [lsPath, setLsPath] = useState('/sdcard/');
  const [mkdirPath, setMkdirPath] = useState('/sdcard/test/');
  const [browserTarget, setBrowserTarget] = useState<'pull' | 'push' | null>(null);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <h3 className="text-sm font-medium text-zinc-400 mb-3">从设备拉取</h3>
          <div className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-zinc-400">设备路径</label>
              <div className="flex gap-2">
                <input type="text" value={pullDevice} onChange={(e) => setPullDevice(e.target.value)} className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all" />
                <Button onClick={() => setBrowserTarget('pull')} className="shrink-0 px-3"><Folder className="w-4 h-4" /></Button>
              </div>
            </div>
            <PathInput label="本地路径（保存到）" value={pullLocal} onChange={setPullLocal} type="directory" />
            <Button onClick={() => { let dest = pullLocal.trim(); if (dest.endsWith('/') || dest.endsWith('\\')) { const fileName = pullDevice.split(/[\/\\]/).filter(Boolean).pop(); if (fileName) dest += fileName; } executeCommand(`pull "${pullDevice}" "${dest}"`); }} variant="primary" className="w-full">拉取文件</Button>
          </div>
        </section>
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <h3 className="text-sm font-medium text-zinc-400 mb-3">推送到设备</h3>
          <div className="space-y-4">
            <PathInput label="本地文件" value={pushLocal} onChange={setPushLocal} type="file" />
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-zinc-400">设备路径</label>
              <div className="flex gap-2">
                <input type="text" value={pushDevice} onChange={(e) => setPushDevice(e.target.value)} className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all" />
                <Button onClick={() => setBrowserTarget('push')} className="shrink-0 px-3"><Folder className="w-4 h-4" /></Button>
              </div>
            </div>
            <Button onClick={() => { let dest = pushDevice.trim(); if (dest.endsWith('/') || dest.endsWith('\\')) { const fileName = pushLocal.split(/[\/\\]/).filter(Boolean).pop(); if (fileName) dest += fileName; } executeCommand(`push "${pushLocal}" "${dest}"`); }} variant="primary" className="w-full">推送文件</Button>
          </div>
        </section>
      </div>

      <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
        <h3 className="text-sm font-medium text-zinc-400 mb-3">目录操作</h3>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="flex gap-3 items-end">
            <div className="flex-1">
              <Input label="列目录路径" value={lsPath} onChange={setLsPath} />
            </div>
            <Button onClick={() => executeCommand(`shell ls -la ${lsPath}`)}>列目录</Button>
          </div>
          <div className="flex gap-3 items-end">
            <div className="flex-1">
              <Input label="创建目录路径" value={mkdirPath} onChange={setMkdirPath} />
            </div>
            <Button onClick={() => executeCommand(`shell mkdir -p ${mkdirPath}`)}>创建目录</Button>
          </div>
        </div>
      </section>

      <DeviceFileBrowser isOpen={browserTarget !== null} onClose={() => setBrowserTarget(null)} onSelect={(path: string) => { if (browserTarget === 'pull') setPullDevice(path); else if (browserTarget === 'push') setPushDevice(path); setBrowserTarget(null); }} executeCommand={executeCommand} initialPath={browserTarget === 'pull' ? (pullDevice.endsWith('/') ? pullDevice : (pullDevice.substring(0, pullDevice.lastIndexOf('/') + 1) || '/sdcard/')) : (pushDevice.endsWith('/') ? pushDevice : (pushDevice.substring(0, pushDevice.lastIndexOf('/') + 1) || '/sdcard/'))} />
    </div>
  );
}

export function AppTab({ executeCommand, addLog }: { executeCommand: ExecuteCommandFn; addLog: AddLogFn }) {
  const [activeTab, setActiveTab] = useState('control');
  const [apkPath, setApkPath] = useState('');
  const [pkgName, setPkgName] = useState('');
  const [activity, setActivity] = useState('');
  const [isPackageBrowserOpen, setIsPackageBrowserOpen] = useState(false);

  const handleGetCurrentActivity = async () => {
    addLog('> 正在查询当前活动页面...');
    try {
      const res = await executeCommand('shell dumpsys activity top', undefined, true);
      const output = `${res.stdout || ''}\n${res.stderr || ''}`;
      const patterns = [/ACTIVITY\s+([A-Za-z0-9._$]+\/[A-Za-z0-9._$]+)/, /mResumedActivity:.*\s([A-Za-z0-9._$]+\/[A-Za-z0-9._$]+)/, /topResumedActivity=.*?\s([A-Za-z0-9._$]+\/[A-Za-z0-9._$]+)/];
      let currentActivity = '';
      for (const pattern of patterns) {
        const match = output.match(pattern);
        if (match?.[1]) { currentActivity = match[1]; break; }
      }
      if (currentActivity) addLog(`当前活动页面: ${currentActivity}`);
      else { addLog('未能自动识别当前活动页面。'); if (res.stdout) addLog(res.stdout); if (res.stderr) addLog(res.stderr); }
    } catch (e: any) {
      addLog(`查询当前活动页面失败: ${e.message}`);
    }
  };

  const handleGetLaunchActivity = async () => {
    if (!pkgName.trim()) {
      addLog('请先输入包名后再获取启动页 Activity。');
      return;
    }

    addLog(`> 正在查询包 ${pkgName} 的启动页 Activity...`);
    try {
      const res = await executeCommand(`shell cmd package resolve-activity --brief ${pkgName}`, undefined, true);
      const output = `${res.stdout || ''}\n${res.stderr || ''}`;
      const lines = output
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

      const candidate = lines.find((line) => line.includes('/'));
      if (candidate) {
        addLog(`启动页 Activity: ${candidate}`);
        return;
      }

      const fallback = await executeCommand(`shell monkey -p ${pkgName} -c android.intent.category.LAUNCHER 1`, undefined, true);
      const fallbackOutput = `${fallback.stdout || ''}\n${fallback.stderr || ''}`;
      const match = fallbackOutput.match(/cmp=([A-Za-z0-9._$]+\/[A-Za-z0-9._$]+)/);
      if (match?.[1]) {
        addLog(`启动页 Activity: ${match[1]}`);
        return;
      }

      addLog('未能识别启动页 Activity。');
      if (res.stdout) addLog(res.stdout);
      if (res.stderr) addLog(res.stderr);
    } catch (e: any) {
      addLog(`获取启动页 Activity 失败: ${e.message}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex space-x-1 bg-zinc-900/50 p-1 rounded-lg border border-zinc-800 w-fit">
        <button onClick={() => setActiveTab('control')} className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${activeTab === 'control' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-400 hover:text-zinc-200'}`}>应用控制</button>
        <button onClick={() => setActiveTab('activity')} className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${activeTab === 'activity' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-400 hover:text-zinc-200'}`}>获取Activity信息</button>
      </div>
      {activeTab === 'control' && (
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <div className="space-y-4">
            <PathInput label="APK 路径" value={apkPath} onChange={setApkPath} placeholder="/path/to/app.apk" type="file" />
            <div className="flex gap-3">
              <Button onClick={() => executeCommand(`install "${apkPath}"`)} variant="primary" className="flex-1">安装</Button>
              <Button onClick={() => executeCommand(`install -r "${apkPath}"`)} className="flex-1">安装（替换）</Button>
              <Button onClick={() => executeCommand(`install -g "${apkPath}"`)} className="flex-1">安装（授权）</Button>
            </div>

            <div className="pt-2 border-t border-zinc-800">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-400">包名</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={pkgName}
                    onChange={(e) => setPkgName(e.target.value)}
                    placeholder="com.example.app"
                    className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all"
                  />
                  <Button onClick={() => setIsPackageBrowserOpen(true)} className="shrink-0 px-3">
                    <Package className="w-4 h-4" />
                  </Button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 mt-3">
                <Button onClick={() => executeCommand(`uninstall ${pkgName}`)} variant="danger">卸载</Button>
                <Button onClick={() => executeCommand(`uninstall -k ${pkgName}`)} variant="danger">卸载（保留数据）</Button>
                <Button onClick={() => executeCommand(`shell pm clear ${pkgName}`)} variant="danger">清除应用数据</Button>
                <Button onClick={() => executeCommand(`shell am force-stop ${pkgName}`)}>强制停止</Button>
                <Button onClick={() => executeCommand(`shell monkey -p ${pkgName} -c android.intent.category.LAUNCHER 1`)} variant="primary" className="col-span-2">启动应用</Button>
              </div>
            </div>
          </div>
        </section>
      )}
      {activeTab === 'activity' && (
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <div className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-zinc-400">包名</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={pkgName}
                  onChange={(e) => setPkgName(e.target.value)}
                  placeholder="com.example.app"
                  className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all"
                />
                <Button onClick={() => setIsPackageBrowserOpen(true)} className="shrink-0 px-3">
                  <Package className="w-4 h-4" />
                </Button>
              </div>
            </div>
            <Input label="Activity 名称（可选）" value={activity} onChange={setActivity} placeholder="MainActivity" />
            <Button
              onClick={() => {
                if (activity) executeCommand(`shell am start -n ${pkgName}/${activity}`);
                else executeCommand(`shell monkey -p ${pkgName} -c android.intent.category.LAUNCHER 1`);
              }}
              variant="primary"
              className="w-full"
            >
              启动应用（Activity）
            </Button>
            <Button onClick={handleGetCurrentActivity} className="w-full">查看当前活动页面</Button>
            <Button onClick={handleGetLaunchActivity} className="w-full">获取包启动页 Activity</Button>
          </div>
        </section>
      )}
      <PackageBrowser isOpen={isPackageBrowserOpen} onClose={() => setIsPackageBrowserOpen(false)} onSelect={(pkg: string) => { setPkgName(pkg); setIsPackageBrowserOpen(false); }} executeCommand={executeCommand} />
    </div>
  );
}
export function DebugTab({
  executeCommand,
  selectedDevice,
  startStream,
  stopStream,
  isStreaming,
  addLog,
  aiEnabled,
  setAiEnabled,
  modelConfigs,
  selectedModelId,
  setSelectedModelId,
}: {
  executeCommand: ExecuteCommandFn;
  selectedDevice: string;
  startStream: StartStreamFn;
  stopStream: () => void;
  isStreaming: boolean;
  addLog: AddLogFn;
  aiEnabled: boolean;
  setAiEnabled: (enabled: boolean) => void;
  modelConfigs: AiModelConfig[];
  selectedModelId: string;
  setSelectedModelId: (id: string) => void;
}) {
  const [activeTab, setActiveTab] = useState('logcat');
  const [logFilter, setLogFilter] = useState('');
  const [memPkg, setMemPkg] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [analysisPkg, setAnalysisPkg] = useState('');
  const [analysisReport, setAnalysisReport] = useState<LogAnalysisReport | null>(null);
  const [localErrorCount, setLocalErrorCount] = useState(0);
  const [localRiskLevel, setLocalRiskLevel] = useState<'高' | '中' | '低' | '无'>('无');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [isAnalysisPackageBrowserOpen, setIsAnalysisPackageBrowserOpen] = useState(false);
  const [aiConclusion, setAiConclusion] = useState('');
  const [isAiAnalyzing, setIsAiAnalyzing] = useState(false);
  const [monitorStatus, setMonitorStatus] = useState('');
  const [monitorStartedAt, setMonitorStartedAt] = useState<number | null>(null);
  const [monitorElapsed, setMonitorElapsed] = useState(0);
  const [isMonitorProcessing, setIsMonitorProcessing] = useState(false);
  const notifiedIssueIdsRef = useRef<Set<string>>(new Set());

  const toPlainAiText = (raw: string) => {
    return raw
      .replace(/\r/g, '')
      .replace(/^#{1,6}\s*/gm, '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1')
      .replace(/^\s*[-*]\s+/gm, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/建议标题\s*[:：]\s*/g, '')
      .replace(/具体建议\s*[:：]/g, '参考建议：')
      .trim();
  };

  const isErrorLevelLogLine = (line: string) => {
    const text = line.trim();
    const threadtimeMatch = text.match(
      /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+([VDIWEF])\s+/i
    );
    const levelFromThreadtime = threadtimeMatch?.[1]?.toUpperCase();
    if (levelFromThreadtime === 'E') return true;

    const briefMatch = text.match(/^([VDIWEF])\/[^\s:]+/i);
    const levelFromBrief = briefMatch?.[1]?.toUpperCase();
    return levelFromBrief === 'E';
  };

  const collectErrorContextBlocks = (lines: string[], context = 20) => {
    const errorIndexes: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (isErrorLevelLogLine(lines[i])) errorIndexes.push(i);
    }
    if (errorIndexes.length === 0) {
      return { errorIndexes, blocks: [] as string[] };
    }

    const blocks: string[] = [];
    for (const idx of errorIndexes) {
      const start = Math.max(0, idx - context);
      const end = Math.min(lines.length - 1, idx + context);
      const segment = lines.slice(start, end + 1).join('\n');
      blocks.push(
        `==== E级日志上下文 (行 ${idx + 1}, 范围 ${start + 1}-${end + 1}) ====\n${segment}`
      );
    }

    return { errorIndexes, blocks };
  };

  const collectRuleIssueIndexes = (
    lines: string[],
    issues: Array<{ line: string }>
  ) => {
    const indexes = new Set<number>();
    for (const issue of issues) {
      const issueLine = issue.line.trim();
      if (!issueLine) continue;
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].trim() === issueLine || lines[i].includes(issueLine)) {
          indexes.add(i);
        }
      }
    }
    return Array.from(indexes).sort((a, b) => a - b);
  };

  const buildContextLogsByIndexes = (
    lines: string[],
    triggerIndexes: number[],
    context = 20
  ) => {
    if (triggerIndexes.length === 0) return [];
    const ranges = triggerIndexes
      .map((idx) => ({
        start: Math.max(0, idx - context),
        end: Math.min(lines.length - 1, idx + context),
      }))
      .sort((a, b) => a.start - b.start);

    const merged: Array<{ start: number; end: number }> = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (!last || range.start > last.end + 1) {
        merged.push({ ...range });
      } else {
        last.end = Math.max(last.end, range.end);
      }
    }

    const output: string[] = [];
    for (const range of merged) {
      output.push(...lines.slice(range.start, range.end + 1));
    }
    return output;
  };

  const handleFilterLog = async () => {
    if (!logFilter.trim()) {
      executeCommand('logcat -d');
      return;
    }
    addLog(`> 执行命令: adb logcat -d (关键词过滤: ${logFilter})`);
    try {
      const data = await executeCommand('logcat -d', undefined, true);
      if (data.stderr) addLog(data.stderr);
      if (data.stdout) {
        const keywords = logFilter.trim().split(/\s+/);
        const lines = data.stdout.split('\n');
        const filteredLines = lines.filter((line: string) => keywords.every((kw) => line.includes(kw)));
        if (filteredLines.length > 0) addLog(filteredLines.join('\n'));
        else addLog(`> 未找到匹配日志: "${logFilter}"`);
      }
    } catch (e: any) {
      addLog(`日志过滤执行失败: ${e.message}`);
    }
  };

  const handleRealtimeLog = () => {
    if (isStreaming) {
      stopStream();
      return;
    }
    if (!logFilter.trim()) {
      startStream('logcat');
      return;
    }
    startStream('logcat', undefined, logFilter.trim().split(/\s+/));
  };

  const runAnalyze = async (fromMonitor = false) => {
    const pkg = analysisPkg.trim();
    if (!pkg) {
      if (!fromMonitor) addLog('请先输入待分析包名。');
      return;
    }

    if (!fromMonitor) setIsAnalyzing(true);
    try {
      const data = await executeCommand('logcat -d', undefined, true);
      const raw = `${data.stdout || ''}\n${data.stderr || ''}`;
      const lines = raw.split('\n').filter((line: string) => line.trim().length > 0);
      const pkgLines = lines.filter((line: string) =>
        pkg ? line.toLowerCase().includes(pkg.toLowerCase()) : true
      );
      const targetLogs = pkgLines.length > 0 ? pkgLines : lines;

      const { errorIndexes, blocks } = collectErrorContextBlocks(targetLogs, 20);
      setLocalErrorCount(errorIndexes.length);

      const report = analyzeLogs(raw, pkg);
      setAnalysisReport(report);
      setAiConclusion('');

      if (!fromMonitor) {
        addLog(`AI日志分析: ${report.summary}`);
      }

      const hasErrorLevelIssues = errorIndexes.length > 0;
      const hasRuleBasedIssues = report.issues.length > 0;
      const hasAnyLocalIssues = hasErrorLevelIssues || hasRuleBasedIssues;

      let riskLevel: '高' | '中' | '低' | '无' = '无';
      if (hasRuleBasedIssues) {
        if (report.issues.some((i) => i.severity === 'critical' || i.severity === 'high')) {
          riskLevel = '高';
        } else {
          riskLevel = '中';
        }
      } else if (hasErrorLevelIssues) {
        // E级日志存在但未命中ANR/崩溃等规则风险，归类为低风险。
        riskLevel = '低';
      }
      setLocalRiskLevel(riskLevel);
      if (riskLevel !== '无') {
        addLog(`本地风险等级: ${riskLevel}`);
      }

      if (hasErrorLevelIssues) {
        addLog(`本地E级检查: 发现${errorIndexes.length}条E级日志，输出每条上下20行上下文。`);
        for (const block of blocks) {
          addLog(block);
        }
      }

      if (hasRuleBasedIssues) {
        addLog(`本地规则检查: 发现${report.issues.length}条风险日志（ANR/崩溃/无响应等）。`);
      }

      if (!hasAnyLocalIssues) {
        addLog('本地分析未检测到错误（无E级、无ANR/崩溃/无响应），已终止本次大模型调用。');
        return;
      }

      const ruleIssueIndexes = collectRuleIssueIndexes(targetLogs, report.issues);
      const aiTriggerIndexes = Array.from(new Set([...errorIndexes, ...ruleIssueIndexes])).sort(
        (a, b) => a - b
      );
      const aiContextLogs = buildContextLogsByIndexes(targetLogs, aiTriggerIndexes, 20);
      addLog(`AI输入裁剪: 触发行${aiTriggerIndexes.length}处，提交${aiContextLogs.length}行上下文日志。`);

      if (aiEnabled) {
        const model = modelConfigs.find((m) => m.id === selectedModelId);
        if (!model) {
          if (!fromMonitor) addLog('AI分析已开启，但未选择可用模型。');
        } else if (!model.apiKey.trim()) {
          if (!fromMonitor) addLog('AI分析已开启，但当前模型未配置 API Key。');
        } else {
          const sampleLogs = targetLogs.slice(-80);
          if (!fromMonitor) setIsAiAnalyzing(true);
          try {
            const aiRes = await analyzeLogsWithAi({
              apiKey: model.apiKey,
              model: model.modelName,
              baseUrl: model.baseUrl || 'https://api.openai.com/v1',
              packageName: pkg,
              summary: report.summary,
              filteredLogs: aiContextLogs,
              sampleLogs,
            });
            if (aiRes.success && aiRes.conclusion) {
              setAiConclusion(toPlainAiText(aiRes.conclusion));
              if (!fromMonitor) {
                addLog(
                  `已完成大模型日志分析：分析${aiRes.analyzedLines ?? targetLogs.length}行，分片${aiRes.chunkCount ?? '-'}，日志文件 ${aiRes.logFilePath || 'log.txt'}`
                );
              }
            } else if (!fromMonitor) {
              addLog(`大模型分析失败: ${aiRes.error || '未知错误'}`);
            }
          } catch (e: any) {
            if (!fromMonitor) addLog(`大模型分析失败: ${e.message}`);
          } finally {
            if (!fromMonitor) setIsAiAnalyzing(false);
          }
        }
      }

      const newCriticalOrHigh = report.issues.filter(
        (issue) => (issue.severity === 'critical' || issue.severity === 'high') && !notifiedIssueIdsRef.current.has(issue.id)
      );
      if (newCriticalOrHigh.length > 0) {
        newCriticalOrHigh.forEach((issue) => notifiedIssueIdsRef.current.add(issue.id));
        const top = newCriticalOrHigh[0];
        addLog(`日志告警[${top.severity.toUpperCase()}][${top.type}]: ${top.line}`);
      }
    } catch (e: any) {
      if (!fromMonitor) addLog(`AI日志分析失败: ${e.message}`);
    } finally {
      if (!fromMonitor) setIsAnalyzing(false);
    }
  };

  const runStartupMonitor = async () => {
    if (isMonitoring) {
      setIsMonitoring(false);
      setIsMonitorProcessing(true);
      setMonitorStartedAt(null);
      setMonitorStatus('已停止采集，正在处理已采集日志...');
      addLog('启动自监测: 已停止采集，正在处理已采集日志...');
      try {
        await stopStartupMonitor();
      } catch (e: any) {
        addLog(`停止启动自监测失败: ${e.message}`);
      }
      return;
    }

    const durationSeconds = 180;
    const pkg = analysisPkg.trim();
    if (!pkg) {
      addLog('请先输入启动自监测包名。');
      return;
    }
    setIsMonitoring(true);
    setAiConclusion('');
    setAnalysisReport(null);
    setLocalErrorCount(0);
    setLocalRiskLevel('无');
    setMonitorStartedAt(Date.now());
    setMonitorElapsed(0);
    setMonitorStatus('正在清空日志并启动实时采集...');
    addLog('启动自监测: 正在清空设备日志...');
    addLog(`启动自监测: 日志清空后会实时采集 ${durationSeconds} 秒；你现在可以启动目标应用复现问题。`);
    try {
      setMonitorStatus('实时采集中，可点击停止提前进入分析...');
      const result = await runDeepSeekStartupMonitor({
        device: selectedDevice,
        packageName: pkg,
        durationSeconds,
      });
      setMonitorStatus('采集结束，DeepSeek 网页分析完成。');
      setIsMonitorProcessing(false);
      setAiConclusion(toPlainAiText(result.conclusion || ''));
      setLocalErrorCount(result.issueCount || 0);
      setLocalRiskLevel((result.issueCount || 0) > 0 ? '低' : '无');
      addLog(
        `启动自监测完成: 扫描${result.scannedLines || 0}行，问题触发${result.issueCount || 0}处，上下文${result.contextLineCount || 0}行。`
      );
      if (result.issueFilePath) {
        addLog(`问题日志文件: ${result.issueFilePath}`);
      }
      if (result.stderr?.trim()) {
        addLog(result.stderr.trim());
      }
    } catch (e: any) {
      setMonitorStatus('启动自监测失败。');
      addLog(`启动自监测失败: ${e.message}`);
    } finally {
      setIsMonitoring(false);
      setIsMonitorProcessing(false);
      setMonitorStartedAt(null);
    }
  };

  useEffect(() => {
    if (!monitorStartedAt) return;
    const timer = window.setInterval(() => {
      setMonitorElapsed(Math.floor((Date.now() - monitorStartedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [monitorStartedAt]);

  const severityClass = (severity: string) => {
    if (severity === 'critical') return 'text-red-400 border-red-500/30';
    if (severity === 'high') return 'text-amber-400 border-amber-500/30';
    return 'text-sky-400 border-sky-500/30';
  };

  return (
    <div className="space-y-6">
      <div className="flex space-x-1 bg-zinc-900/50 p-1 rounded-lg border border-zinc-800 w-fit">
        <button onClick={() => setActiveTab('logcat')} className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${activeTab === 'logcat' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-400 hover:text-zinc-200'}`}>日志</button>
        <button onClick={() => setActiveTab('perf')} className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${activeTab === 'perf' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-400 hover:text-zinc-200'}`}>性能与服务</button>
      </div>
      {activeTab === 'logcat' && (
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <div className="space-y-4">
            <div className="flex gap-3">
              <Button onClick={() => executeCommand('logcat -d')} className="flex-1">导出日志</Button>
              <Button onClick={() => executeCommand('logcat -c')} variant="danger" className="flex-1">清空日志</Button>
            </div>
            <div className="flex gap-3 items-end">
              <div className="flex-1">
                <Input label="过滤关键词（空格分隔）" value={logFilter} onChange={setLogFilter} placeholder="例如 com.example.app E" />
              </div>
              <Button onClick={handleFilterLog}>过滤</Button>
              <Button onClick={handleRealtimeLog} variant={isStreaming ? 'danger' : 'primary'} className="flex items-center gap-2">
                {isStreaming ? '停止实时' : <><Play className="w-4 h-4" />实时</>}
              </Button>
            </div>

            <div className="pt-4 border-t border-zinc-800 space-y-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-400">AI日志分析包名</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={analysisPkg}
                    onChange={(e) => setAnalysisPkg(e.target.value)}
                    placeholder="例如 com.example.app"
                    className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all"
                  />
                  <Button onClick={() => setIsAnalysisPackageBrowserOpen(true)} className="shrink-0 px-3">
                    <Package className="w-4 h-4" />
                  </Button>
                </div>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="flex items-center justify-between bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2">
                  <span className="text-sm text-zinc-300">启用大模型分析</span>
                  <button
                    onClick={() => setAiEnabled(!aiEnabled)}
                    className={`px-2.5 py-1 rounded text-xs border transition-colors ${
                      aiEnabled
                        ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                        : 'border-zinc-700 bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    {aiEnabled ? '已开启' : '已关闭'}
                  </button>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-zinc-400">AI模型</label>
                  <select
                    value={selectedModelId}
                    onChange={(e) => setSelectedModelId(e.target.value)}
                    className="bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all"
                  >
                    <option value="">请选择模型</option>
                    {modelConfigs.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.modelName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex gap-3">
                <Button onClick={() => runAnalyze(false)} variant="primary" className="flex-1" disabled={isAnalyzing}>
                  {isAnalyzing ? '分析中...' : '分析当前日志'}
                </Button>
                <Button
                  onClick={runStartupMonitor}
                  variant={isMonitoring ? 'danger' : 'primary'}
                  className="flex-1"
                  disabled={isMonitorProcessing}
                >
                  {isMonitoring ? '停止自监测' : isMonitorProcessing ? '处理中...' : '启动自监测'}
                </Button>
              </div>
              {monitorStatus && (
                <div className="text-xs text-zinc-400 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
                  {monitorStatus}{monitorStartedAt ? ` 已运行 ${monitorElapsed}s / 180s` : ''}
                </div>
              )}

              {analysisReport && (
                <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-3">
                  <div className="text-sm text-zinc-300">{analysisReport.summary}</div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-300">ANR: {analysisReport.counts.ANR}</div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-300">崩溃: {analysisReport.counts.CRASH + analysisReport.counts.NATIVE_CRASH}</div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-300">进程死亡: {analysisReport.counts.PROCESS_DIED}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-300">低风险(E级): {localErrorCount}</div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-300">本地风险等级: {localRiskLevel}</div>
                  </div>
                  <div className="max-h-52 overflow-y-auto space-y-2">
                    {analysisReport.issues.length === 0 && (
                      <div className="text-xs text-zinc-500">未发现与包名相关的明显异常。</div>
                    )}
                    {analysisReport.issues.map((issue) => (
                      <div key={issue.id} className={`text-xs border rounded px-2 py-1 ${severityClass(issue.severity)}`}>
                        [{issue.type}] {issue.line}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {(aiEnabled || aiConclusion || isAiAnalyzing || isMonitorProcessing) && (
                <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-2">
                  <div className="text-xs text-zinc-500">大模型分析结果</div>
                  {isAiAnalyzing ? (
                    <div className="text-sm text-zinc-400">AI 分析中...</div>
                  ) : aiConclusion ? (
                    <div className="text-sm text-zinc-200 whitespace-pre-wrap">{aiConclusion}</div>
                  ) : (
                    <div className="text-sm text-zinc-500">暂无 AI 结果。</div>
                  )}
                </div>
              )}
            </div>
          </div>
          <PackageBrowser
            isOpen={isAnalysisPackageBrowserOpen}
            onClose={() => setIsAnalysisPackageBrowserOpen(false)}
            onSelect={(pkg: string) => {
              setAnalysisPkg(pkg);
              setIsAnalysisPackageBrowserOpen(false);
            }}
            executeCommand={executeCommand}
          />
        </section>
      )}
      {activeTab === 'perf' && (
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <div className="space-y-4">
            <Button onClick={() => executeCommand('shell top -n 10')} className="w-full">CPU 前十进程</Button>
            <div className="flex gap-3 items-end pt-2 border-t border-zinc-800">
              <div className="flex-1"><Input label="包名（内存）" value={memPkg} onChange={setMemPkg} /></div>
              <Button onClick={() => executeCommand(`shell dumpsys meminfo ${memPkg}`)}>内存信息</Button>
            </div>
            <div className="flex gap-3 items-end pt-2 border-t border-zinc-800">
              <div className="flex-1"><Input label="服务名" value={serviceName} onChange={setServiceName} /></div>
              <Button onClick={() => executeCommand(`shell dumpsys activity services ${serviceName}`)}>服务信息</Button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

export function UtilsTab({ executeCommand }: { executeCommand: ExecuteCommandFn }) {
  const [activeTab, setActiveTab] = useState('media');
  const [customCmd, setCustomCmd] = useState('');
  const [recordDuration, setRecordDuration] = useState('10');
  const [recordFileName, setRecordFileName] = useState('');
  const [recordLocalPath, setRecordLocalPath] = useState('./');
  const [recordResolution, setRecordResolution] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [screenshotFileName, setScreenshotFileName] = useState('');
  const [screenshotLocalPath, setScreenshotLocalPath] = useState('./');
  const [timeInput, setTimeInput] = useState('');
  const [timestampOutput, setTimestampOutput] = useState('');
  const [timestampError, setTimestampError] = useState('');

  const getTimestampFilename = (ext: string) => {
    const now = new Date();
    return `ADB_${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.${ext}`;
  };

  const joinLocalPath = (dir: string, fileName: string) => {
    const normalizedDir = (dir.trim() || '.').replace(/[\\/]+$/, '');
    const separator = normalizedDir.includes('\\') ? '\\' : '/';
    return `${normalizedDir}${separator}${fileName}`;
  };

  const handleRecordScreen = async () => {
    if (isRecording) return;
    setIsRecording(true);
    const rawFileName = recordFileName.trim() || getTimestampFilename('mp4');
    const currentFileName = rawFileName.toLowerCase().endsWith('.mp4') ? rawFileName : `${rawFileName}.mp4`;
    const devicePath = `/sdcard/${currentFileName}`;
    const sizeParam = recordResolution.trim() ? `--size ${recordResolution.trim()}` : '';
    try {
      await executeCommand(`shell screenrecord ${sizeParam} --time-limit ${recordDuration} ${devicePath}`);
      const dest = joinLocalPath(recordLocalPath, currentFileName);
      await executeCommand(`pull "${devicePath}" "${dest}"`);
      await executeCommand(`shell rm "${devicePath}"`);
    } finally {
      setIsRecording(false);
    }
  };

  const handleScreenshot = async () => {
    const currentFileName = screenshotFileName.trim() || getTimestampFilename('png');
    const finalFileName = currentFileName.toLowerCase().endsWith('.png') ? currentFileName : `${currentFileName}.png`;
    let destDir = screenshotLocalPath.trim() || '.';
    if (!destDir.endsWith('/') && !destDir.endsWith('\\')) destDir += '/';
    await executeCommand(`exec-out screencap -p > "${destDir + finalFileName}"`);
  };

  const formatBeijingTime = (timestamp: number) => {
    const beijingDate = new Date(timestamp + 8 * 60 * 60 * 1000);
    const year = beijingDate.getUTCFullYear();
    const month = String(beijingDate.getUTCMonth() + 1).padStart(2, '0');
    const day = String(beijingDate.getUTCDate()).padStart(2, '0');
    const hour = String(beijingDate.getUTCHours()).padStart(2, '0');
    const minute = String(beijingDate.getUTCMinutes()).padStart(2, '0');
    const second = String(beijingDate.getUTCSeconds()).padStart(2, '0');
    const milli = String(beijingDate.getUTCMilliseconds()).padStart(3, '0');
    return `${year}-${month}-${day} ${hour}:${minute}:${second}.${milli}`;
  };

  const handleConvertTimestamp = () => {
    const raw = timeInput.trim();
    setTimestampError('');

    if (!raw) {
      setTimestampOutput(String(Date.now()));
      return;
    }

    if (/^\d{13}$/.test(raw)) {
      const timestamp = Number(raw);
      if (!Number.isSafeInteger(timestamp)) {
        setTimestampOutput('');
        setTimestampError('13 位时间戳超出有效范围。');
        return;
      }
      setTimestampOutput(formatBeijingTime(timestamp));
      return;
    }

    const normalized = raw.replace('T', ' ');
    const match = normalized.match(
      /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/
    );
    if (!match) {
      setTimestampOutput('');
      setTimestampError('格式错误，请输入本地时间：YYYY-MM-DD HH:mm:ss.SSS，或输入 13 位时间戳。');
      return;
    }

    const year = match[1];
    const month = match[2];
    const day = match[3];
    const hour = match[4] || '00';
    const minute = match[5] || '00';
    const second = match[6] || '00';
    const milli = (match[7] || '0').padEnd(3, '0').slice(0, 3);

    const beijingIso = `${year}-${month}-${day}T${hour}:${minute}:${second}.${milli}+08:00`;
    const ts = Date.parse(beijingIso);

    if (Number.isNaN(ts)) {
      setTimestampOutput('');
      setTimestampError('无法解析该时间，请检查输入是否有效。');
      return;
    }

    setTimestampOutput(String(ts));
  };

  return (
    <div className="space-y-6">
      <div className="flex space-x-1 bg-zinc-900/50 p-1 rounded-lg border border-zinc-800 w-fit">
        <button
          onClick={() => setActiveTab('media')}
          className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${activeTab === 'media' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-400 hover:text-zinc-200'}`}
        >
          截图与录屏
        </button>
        <button
          onClick={() => setActiveTab('fs')}
          className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${activeTab === 'fs' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-400 hover:text-zinc-200'}`}
        >
          时间戳转换
        </button>
      </div>

      {activeTab === 'media' && (
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-zinc-950/40 border border-zinc-800 rounded-lg p-4">
              <h3 className="text-sm font-medium text-zinc-400 mb-3">截图</h3>
              <div className="space-y-3 mb-3">
                <Input label="文件名（留空自动）" value={screenshotFileName} onChange={setScreenshotFileName} placeholder="自动生成" />
                <PathInput label="保存到本地路径" value={screenshotLocalPath} onChange={setScreenshotLocalPath} type="directory" />
              </div>
              <Button onClick={handleScreenshot} className="w-full">执行截图</Button>
            </div>

            <div className="bg-zinc-950/40 border border-zinc-800 rounded-lg p-4">
              <h3 className="text-sm font-medium text-zinc-400 mb-3">录屏</h3>
              <div className="grid grid-cols-2 gap-3 mb-3">
                <Input label="时长（秒）" value={recordDuration} onChange={setRecordDuration} type="number" />
                <Input label="分辨率（可选）" value={recordResolution} onChange={setRecordResolution} placeholder="例如 1280x720" />
              </div>
              <div className="space-y-3 mb-3">
                <Input label="设备文件名" value={recordFileName} onChange={setRecordFileName} placeholder="自动生成" />
                <PathInput label="保存到本地路径" value={recordLocalPath} onChange={setRecordLocalPath} type="directory" />
              </div>
              <Button onClick={handleRecordScreen} className="w-full" disabled={isRecording} variant={isRecording ? 'danger' : 'primary'}>
                {isRecording ? `录制中（最多 ${recordDuration} 秒）` : '录制并拉取到本地'}
              </Button>
            </div>
          </div>

          <div className="pt-4 mt-4 border-t border-zinc-800">
            <Input label="自定义 ADB 命令（不带 adb 前缀）" value={customCmd} onChange={setCustomCmd} placeholder="shell pm list packages" />
            <Button onClick={() => executeCommand(customCmd)} variant="primary" className="w-full mt-3">执行</Button>
          </div>
        </section>
      )}

      {activeTab === 'fs' && (
        <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
          <div className="space-y-4">
            <div className="space-y-3">
              <Input
                label="本地时间或 13 位时间戳"
                value={timeInput}
                onChange={setTimeInput}
                placeholder="例如 2026-04-14 16:20:30.123 或 1786782030123"
              />
              <Button onClick={handleConvertTimestamp} variant="primary" className="w-full">
                互相转换
              </Button>
              {timestampOutput && (
                <div className="text-sm text-emerald-400 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
                  转换结果: {timestampOutput}
                </div>
              )}
              {timestampError && (
                <div className="text-sm text-red-400 bg-zinc-950 border border-red-500/30 rounded-lg px-3 py-2">
                  {timestampError}
                </div>
              )}
              {!timeInput.trim() && !timestampError && (
                <div className="text-xs text-zinc-500">
                  说明：不输入时默认输出当前 13 位时间戳；输入 13 位时间戳时输出北京时间。
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

export function ModelTab({
  modelConfigs,
  setModelConfigs,
}: {
  modelConfigs: AiModelConfig[];
  setModelConfigs: (models: AiModelConfig[]) => void;
}) {
  const [modelName, setModelName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [importStatus, setImportStatus] = useState('');
  const [isImportingModels, setIsImportingModels] = useState(false);

  const addModel = () => {
    const trimmedName = modelName.trim();
    const trimmedKey = apiKey.trim();
    const trimmedBaseUrl = baseUrl.trim() || 'https://api.openai.com/v1';
    if (!trimmedName || !trimmedKey) return;

    const newModel: AiModelConfig = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      modelName: trimmedName,
      apiKey: trimmedKey,
      baseUrl: trimmedBaseUrl,
    };
    setModelConfigs([...modelConfigs, newModel]);
    setModelName('');
    setApiKey('');
    setBaseUrl('https://api.openai.com/v1');
  };

  const removeModel = (id: string) => {
    setModelConfigs(modelConfigs.filter((m) => m.id !== id));
  };

  const importLocalModels = async () => {
    setIsImportingModels(true);
    setImportStatus('正在读取 AIModles/modles.md...');
    try {
      const res = await importLocalModelConfigs();
      const imported = res.models || [];
      if (imported.length === 0) {
        setImportStatus(`未识别到有效模型数据${res.skippedBlocks ? `，已忽略 ${res.skippedBlocks} 个无效块` : ''}。`);
        return;
      }

      const existingKeys = new Set(
        modelConfigs.map((model) => `${model.modelName.trim().toLowerCase()}|${(model.baseUrl || '').trim().toLowerCase()}`)
      );
      const newModels: AiModelConfig[] = [];
      for (const item of imported) {
        const key = `${item.modelName.trim().toLowerCase()}|${item.baseUrl.trim().toLowerCase()}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        newModels.push({
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          modelName: item.modelName,
          apiKey: item.apiKey,
          baseUrl: item.baseUrl,
        });
      }

      if (newModels.length > 0) {
        setModelConfigs([...modelConfigs, ...newModels]);
      }
      setModelName('');
      setApiKey('');
      setBaseUrl('https://api.openai.com/v1');
      setImportStatus(
        `已从 ${res.sourcePath || 'AIModles/modles.md'} 识别 ${imported.length} 个模型，新增 ${newModels.length} 个。`
      );
    } catch (e: any) {
      setImportStatus(`自动导入失败: ${e.message}`);
    } finally {
      setIsImportingModels(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
        <h3 className="text-sm font-medium text-zinc-400 mb-3">新增模型配置</h3>
        <div className="space-y-3">
          <Input label="模型名称" value={modelName} onChange={setModelName} placeholder="例如 gpt-4.1-mini" />
          <Input label="API Key" value={apiKey} onChange={setApiKey} placeholder="sk-..." />
          <Input label="Base URL" value={baseUrl} onChange={setBaseUrl} placeholder="例如 https://api.openai.com/v1" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Button onClick={addModel} variant="primary" className="w-full">保存模型</Button>
            <Button onClick={importLocalModels} className="w-full" disabled={isImportingModels}>
              {isImportingModels ? '导入中...' : '自动识别导入'}
            </Button>
          </div>
          {importStatus && (
            <div className="text-xs text-zinc-400 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
              {importStatus}
            </div>
          )}
        </div>
      </section>

      <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5">
        <h3 className="text-sm font-medium text-zinc-400 mb-3">已配置模型</h3>
        <div className="space-y-2">
          {modelConfigs.length === 0 && (
            <div className="text-sm text-zinc-500">暂无模型配置。</div>
          )}
          {modelConfigs.map((model) => (
            <div key={model.id} className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm text-zinc-200 truncate">{model.modelName}</div>
                <div className="text-xs text-zinc-500 truncate">URL: {model.baseUrl || 'https://api.openai.com/v1'}</div>
                <div className="text-xs text-zinc-500">Key: {model.apiKey.slice(0, 6)}******</div>
              </div>
              <Button onClick={() => removeModel(model.id)} variant="danger" className="shrink-0">删除</Button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function MonkeyTab({ executeCommand }: { executeCommand: ExecuteCommandFn }) {
  const [pkg, setPkg] = useState('');
  const [events, setEvents] = useState('1000');
  const [delay, setDelay] = useState('100');
  const [pctTouch, setPctTouch] = useState('35');
  const [pctMotion, setPctMotion] = useState('20');
  const [pctNav, setPctNav] = useState('10');
  const [pctMajorNav, setPctMajorNav] = useState('15');
  const [isPackageBrowserOpen, setIsPackageBrowserOpen] = useState(false);

  const runMonkey = () => {
    if (!pkg) return;
    executeCommand(`shell monkey -p ${pkg} --throttle ${delay} --pct-touch ${pctTouch} --pct-motion ${pctMotion} --pct-nav ${pctNav} --pct-majornav ${pctMajorNav} --ignore-crashes --ignore-timeouts --ignore-security-exceptions ${events}`);
  };

  return (
    <div className="space-y-6">
      <div className="flex space-x-1 bg-zinc-900/50 p-1 rounded-lg border border-zinc-800 w-fit"><button className="px-4 py-2 text-sm font-medium rounded-md bg-zinc-800 text-zinc-100 shadow-sm">Monkey 测试配置</button></div>
      <section className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-5"><div className="space-y-4"><div className="flex flex-col gap-1.5"><label className="text-xs font-medium text-zinc-400">目标包名</label><div className="flex gap-2"><input type="text" value={pkg} onChange={(e) => setPkg(e.target.value)} placeholder="com.example.app" className="flex-1 bg-zinc-950 border border-zinc-800 text-zinc-200 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 focus:border-emerald-500/50 transition-all" /><Button onClick={() => setIsPackageBrowserOpen(true)} className="shrink-0 px-3"><Package className="w-4 h-4" /></Button></div></div><div className="grid grid-cols-2 gap-4"><Input label="事件数量" value={events} onChange={setEvents} type="number" /><Input label="节流（毫秒）" value={delay} onChange={setDelay} type="number" /></div><div className="pt-4 border-t border-zinc-800"><h3 className="text-sm font-medium text-zinc-400 mb-3">事件占比</h3><div className="grid grid-cols-2 gap-4"><Input label="触摸 (%)" value={pctTouch} onChange={setPctTouch} type="number" /><Input label="滑动 (%)" value={pctMotion} onChange={setPctMotion} type="number" /><Input label="导航 (%)" value={pctNav} onChange={setPctNav} type="number" /><Input label="主要导航 (%)" value={pctMajorNav} onChange={setPctMajorNav} type="number" /></div></div><Button onClick={runMonkey} variant="primary" className="w-full mt-4 py-3 text-base"><Play className="w-5 h-5 mr-2 inline" /> 开始 Monkey 测试</Button></div></section>
      <PackageBrowser isOpen={isPackageBrowserOpen} onClose={() => setIsPackageBrowserOpen(false)} onSelect={(selectedPkg: string) => { setPkg(selectedPkg); setIsPackageBrowserOpen(false); }} executeCommand={executeCommand} />
    </div>
  );
}



import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Link,
  Menu,
  MonitorPlay,
  RefreshCw,
  Terminal,
  Trash2,
  Unlink,
} from 'lucide-react';
import { ScreenMirror, DeviceTab, FileTab, AppTab, DebugTab, UtilsTab, MonkeyTab, ModelTab } from './components/tabs';
import { getDevices, executeAdb, connectAdb, disconnectAdb, buildStreamUrl } from './services/adbApi';
import { MAIN_TABS, MainTabId } from './constants/tabs';
import { Device } from './types/adb';
import { AiModelConfig } from './types/ai';
import { loadSecureModelConfigs, saveSecureModelConfigs } from './utils/secureModelStore';

type AppControlResult = {
  success: boolean;
  error?: string;
};

declare global {
  interface Window {
    adbAppControl?: {
      restart: () => Promise<AppControlResult>;
    };
  }
}

export default function App() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<MainTabId>('utils');
  const [logs, setLogs] = useState<string[]>([]);
  const logEndRef = useRef<HTMLDivElement>(null);

  const [connectAddress, setConnectAddress] = useState('192.168.1.100:5555');
  const [logPosition, setLogPosition] = useState<'right' | 'bottom'>('right');
  const [terminalHeight, setTerminalHeight] = useState(300);
  const [terminalWidth, setTerminalWidth] = useState(420);
  const [isDragging, setIsDragging] = useState(false);
  const [activeStream, setActiveStream] = useState<EventSource | null>(null);
  const [isLogsExpanded, setIsLogsExpanded] = useState(true);
  const [showScreenMirror, setShowScreenMirror] = useState(false);
  const [isCasting, setIsCasting] = useState(false);
  const [bitrate, setBitrate] = useState('2000000');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [expandedWidth, setExpandedWidth] = useState(220);
  const [toast, setToast] = useState<{ message: string; visible: boolean }>({ message: '', visible: false });
  const [modelConfigs, setModelConfigs] = useState<AiModelConfig[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [aiEnabled, setAiEnabled] = useState(false);
  const [isModelStoreReady, setIsModelStoreReady] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false);
  const pendingLogsRef = useRef<string[]>([]);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const measureRef = useRef<HTMLDivElement>(null);
  const LOG_LIMIT = 2000;
  const LOG_FLUSH_INTERVAL_MS = 80;

  const showToast = (message: string) => {
    setToast({ message, visible: true });
    setTimeout(() => setToast((t) => ({ ...t, visible: false })), 3000);
  };

  useEffect(() => {
    if (measureRef.current) {
      setExpandedWidth(measureRef.current.offsetWidth);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { models } = await loadSecureModelConfigs();
        if (!cancelled) setModelConfigs(models);
      } catch {
        // Ignore invalid local cache.
      } finally {
        if (!cancelled) setIsModelStoreReady(true);
      }
    })();
    try {
      const rawSelected = window.localStorage.getItem('adb_fast_tools_selected_model');
      const rawEnabled = window.localStorage.getItem('adb_fast_tools_ai_enabled');
      if (typeof rawSelected === 'string') setSelectedModelId(rawSelected);
      if (rawEnabled === '1') setAiEnabled(true);
    } catch {
      // Ignore invalid local cache.
    }
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isModelStoreReady) return;
    void saveSecureModelConfigs(modelConfigs);
  }, [modelConfigs, isModelStoreReady]);

  useEffect(() => {
    window.localStorage.setItem('adb_fast_tools_selected_model', selectedModelId);
  }, [selectedModelId]);

  useEffect(() => {
    window.localStorage.setItem('adb_fast_tools_ai_enabled', aiEnabled ? '1' : '0');
  }, [aiEnabled]);

  useEffect(() => {
    if (selectedModelId && !modelConfigs.some((m) => m.id === selectedModelId)) {
      setSelectedModelId('');
    }
  }, [modelConfigs, selectedModelId]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging) return;
      if (logPosition === 'bottom') {
        const newHeight = window.innerHeight - e.clientY;
        setTerminalHeight(Math.min(Math.max(newHeight, 150), window.innerHeight - 220));
      } else {
        const newWidth = window.innerWidth - e.clientX;
        const maxWidth = Math.max(320, window.innerWidth - 520);
        setTerminalWidth(Math.min(Math.max(newWidth, 320), maxWidth));
      }
    };

    const handleMouseUp = () => setIsDragging(false);

    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.body.style.userSelect = 'none';
    } else {
      document.body.style.userSelect = '';
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.userSelect = '';
    };
  }, [isDragging, logPosition]);

  useEffect(() => {
    if (showScreenMirror) {
      setIsLogsExpanded(false);
    }
  }, [showScreenMirror]);

  const flushPendingLogs = () => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (pendingLogsRef.current.length === 0) return;

    const batch = pendingLogsRef.current;
    pendingLogsRef.current = [];
    setLogs((prev) => {
      const next = [...prev, ...batch];
      if (next.length > LOG_LIMIT) {
        return next.slice(next.length - LOG_LIMIT);
      }
      return next;
    });
  };

  const addLog = (msg: string) => {
    if (!msg) return;
    const normalized = msg.replace(/\r/g, '');
    const lines = normalized.split('\n');
    for (const line of lines) {
      pendingLogsRef.current.push(line);
    }
    if (!flushTimerRef.current) {
      flushTimerRef.current = setTimeout(flushPendingLogs, LOG_FLUSH_INTERVAL_MS);
    }
  };

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [logs]);

  useEffect(() => {
    return () => {
      flushPendingLogs();
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
      }
    };
  }, []);

  const fetchDevices = async () => {
    try {
      const data = await getDevices();
      if (data.devices) {
        setDevices(data.devices);
        const deviceNames = data.devices
          .map((d) => d.displayName || d.name || d.id)
          .join('\n');
        addLog(
          `设备列表已刷新，发现${data.devices.length}台设备：${
            deviceNames ? `\n${deviceNames}` : ''
          }`
        );
      }
      if (data.error) addLog(`获取设备列表失败: ${data.error}`);
    } catch (e: any) {
      addLog(`获取设备列表失败: ${e.message}`);
    }
  };

  const isAdbTcpAddress = (value: string) =>
    /^([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\]):([1-9]\d{0,4})$/.test(value.trim());

  useEffect(() => {
    fetchDevices();
  }, []);

  useEffect(() => {
    if (devices.length === 0) {
      if (selectedDevice !== 'all') setSelectedDevice('all');
      return;
    }

    if (devices.length === 1) {
      const onlyId = devices[0].id;
      if (selectedDevice !== onlyId) setSelectedDevice(onlyId);
      return;
    }

    if (selectedDevice !== 'all' && !devices.some((d) => d.id === selectedDevice)) {
      setSelectedDevice('all');
    }
  }, [devices, selectedDevice]);

  const executeCommand = async (command: string, deviceOverride?: string, silent = false) => {
    const targetDevice = deviceOverride || selectedDevice;
    if (!silent) addLog(`> 执行命令: adb ${targetDevice !== 'all' ? `-s ${targetDevice} ` : ''}${command}`);

    try {
      const data = await executeAdb(command, targetDevice);
      if (!silent) {
        if (data.stdout) addLog(data.stdout);
        if (data.stderr) addLog(data.stderr);
      }
      return data;
    } catch (e: any) {
      if (!silent) addLog(`执行失败: ${e.message}`);
      throw e;
    }
  };

  const connectDevice = async () => {
    if (!isAdbTcpAddress(connectAddress)) {
      addLog('连接失败: 地址格式非法，请使用 host:port。');
      return;
    }
    addLog(`> 执行命令: adb connect ${connectAddress}`);
    try {
      const data = await connectAdb(connectAddress);
      if (data.stdout) addLog(data.stdout);
      if (data.stderr) addLog(data.stderr);
      fetchDevices();
    } catch (e: any) {
      addLog(`连接失败: ${e.message}`);
    }
  };

  const disconnectDevice = async () => {
    if (selectedDevice === 'all') {
      addLog('请先选择要断开的具体设备。');
      return;
    }
    if (!isAdbTcpAddress(selectedDevice)) {
      addLog('断开失败: 仅无线 ADB 地址可断开；USB 设备请直接拔线或关闭调试。');
      return;
    }

    addLog(`> 执行命令: adb disconnect ${selectedDevice}`);
    try {
      const data = await disconnectAdb(selectedDevice);
      if (data.stdout) addLog(data.stdout);
      if (data.stderr) addLog(data.stderr);
      fetchDevices();
      setSelectedDevice('all');
    } catch (e: any) {
      addLog(`断开失败: ${e.message}`);
    }
  };

  const startStream = (command: string, deviceOverride?: string, filters?: string[]) => {
    if (activeStream) {
      activeStream.close();
    }

    const targetDevice = deviceOverride || selectedDevice;
    let logMsg = `> 开始实时日志: adb ${targetDevice !== 'all' ? `-s ${targetDevice} ` : ''}${command}`;
    if (filters && filters.length > 0) {
      logMsg += ` (过滤: ${filters.join(', ')})`;
    }
    addLog(logMsg);

    const url = buildStreamUrl(command, targetDevice, filters);
    const es = new EventSource(url);

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'stdout' || data.type === 'stderr') {
          addLog(data.data);
        } else if (data.type === 'close') {
          addLog(`> 实时日志已结束（退出码: ${data.code}）`);
          es.close();
          setActiveStream(null);
        }
      } catch (e) {
        console.error('Failed to parse stream data', e);
      }
    };

    es.onerror = (err) => {
      console.error('SSE Error:', err);
      addLog('> 实时日志连接异常或已断开，请检查设备连接或网络。');
      es.close();
      setActiveStream(null);
    };

    setActiveStream(es);
  };

  const stopStream = () => {
    if (activeStream) {
      activeStream.close();
      setActiveStream(null);
      addLog('> 实时日志已停止。');
    }
  };

  const toggleScreenMirror = () => {
    if (showScreenMirror) {
      setShowScreenMirror(false);
      setLogPosition('right');
      setIsLogsExpanded(true);
      return;
    }
    setShowScreenMirror(true);
  };

  const restartApp = async () => {
    if (isRestarting) return;
    setIsRestarting(true);
    addLog('> 正在重启应用服务...');

    try {
      if (!window.adbAppControl) {
        window.location.reload();
        return;
      }

      const result = await window.adbAppControl.restart();
      if (!result.success) {
        throw new Error(result.error || '重启失败');
      }
    } catch (e: any) {
      setIsRestarting(false);
      const message = e?.message || '重启失败';
      addLog(`重启失败: ${message}`);
      showToast(message);
    }
  };

  const allDevicesLabel =
    devices.length === 0
      ? '未连接设备'
      : devices.length === 1
      ? devices[0].displayName || devices[0].name || devices[0].id
      : `已连接${devices.length}台设备`;

  const selectDisabled = devices.length <= 1;
  const logsSwitchLabel = logPosition === 'right' ? '移到底部' : '移到右侧';
  const getLogLevelClass = (log: string) => {
    const text = log.trim();
    if (text.startsWith('>')) return 'text-emerald-400';

    // logcat threadtime: "05-30 17:08:53.392  1756  2801 D Tag: message"
    const threadtimeMatch = text.match(/^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+([VDIWEF])\s+/i);
    const levelFromThreadtime = threadtimeMatch?.[1]?.toUpperCase();
    if (levelFromThreadtime) {
      if (levelFromThreadtime === 'F' || levelFromThreadtime === 'E') return 'text-red-400';
      if (levelFromThreadtime === 'W') return 'text-amber-400';
      if (levelFromThreadtime === 'I') return 'text-sky-400';
      if (levelFromThreadtime === 'D') return 'text-indigo-400';
      if (levelFromThreadtime === 'V') return 'text-zinc-500';
    }

    // brief/tag format: "E/Tag( 123): message"
    const briefMatch = text.match(/^([VDIWEF])\/[^\s:]+/i);
    const levelFromBrief = briefMatch?.[1]?.toUpperCase();
    if (levelFromBrief) {
      if (levelFromBrief === 'F' || levelFromBrief === 'E') return 'text-red-400';
      if (levelFromBrief === 'W') return 'text-amber-400';
      if (levelFromBrief === 'I') return 'text-sky-400';
      if (levelFromBrief === 'D') return 'text-indigo-400';
      if (levelFromBrief === 'V') return 'text-zinc-500';
    }
    return 'text-zinc-300';
  };

  const logsPanel = (
    <div
      style={
        logPosition === 'right'
          ? { width: isLogsExpanded ? terminalWidth : 52 }
          : { height: isLogsExpanded ? terminalHeight : 40 }
      }
      className={`bg-zinc-950 flex flex-col shrink-0 transition-all duration-200 ease-in-out ${
        logPosition === 'right' ? 'border-l border-zinc-800' : 'border-t border-zinc-800'
      }`}
    >
      <div
        className="flex items-center justify-between px-3 py-2 border-b border-zinc-800/50 bg-zinc-900/30 cursor-pointer hover:bg-zinc-800/50 transition-colors shrink-0"
        onClick={() => setIsLogsExpanded(!isLogsExpanded)}
      >
        <span className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">
          {isLogsExpanded ? '命令输出' : '日志'}
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setLogPosition((prev) => (prev === 'right' ? 'bottom' : 'right'));
            }}
            className="text-[11px] px-2 py-0.5 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
            title="切换命令输出位置"
          >
            {logsSwitchLabel}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              pendingLogsRef.current = [];
              if (flushTimerRef.current) {
                clearTimeout(flushTimerRef.current);
                flushTimerRef.current = null;
              }
              setLogs([]);
            }}
            className="text-zinc-500 hover:text-zinc-300 transition-colors"
            title="清空日志"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <div className="text-zinc-500">{isLogsExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}</div>
        </div>
      </div>

      {isLogsExpanded && (
        <div className="flex-1 overflow-y-auto p-4 font-mono text-xs text-zinc-400 leading-relaxed min-h-0">
          {logs.length === 0 ? (
            <span className="text-zinc-600 italic">暂无输出...</span>
          ) : (
            logs.map((log, i) => (
              <div
                key={i}
                className={`whitespace-pre-wrap break-words border-b border-zinc-800/30 pb-1 mb-1 last:border-0 ${getLogLevelClass(log)}`}
              >
                {log}
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>
      )}
    </div>
  );

  return (
    <div className="relative flex h-screen bg-zinc-950 text-zinc-300 font-sans overflow-hidden" aria-busy={isRestarting}>
      {isRestarting && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-zinc-950/50 backdrop-blur-md">
          <div className="flex w-full flex-col items-center gap-8">
            <div className="restart-ecg-fullscreen-container">
              <svg
                className="restart-ecg-svg-canvas"
                viewBox="0 0 1000 200"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path
                  className="restart-ecg-head-glow"
                  d="M 0,100 C 150,100 250,100 350,100 C 370,100 380,95 390,100 C 400,105 405,100 410,50 C 412,10 418,175 420,180 C 422,185 427,88 435,100 C 450,118 465,92 485,100 C 510,100 520,100 535,100 C 545,100 550,105 555,40 C 557,-15 563,190 566,195 C 569,200 573,85 585,100 C 600,120 610,95 625,100 C 640,100 647,102 652,85 C 653,60 658,135 660,140 C 662,145 667,95 674,100 C 685,110 695,95 710,100 C 800,100 900,100 1000,100"
                />
                <path
                  className="restart-ecg-real-line"
                  d="M 0,100 C 150,100 250,100 350,100 C 370,100 380,95 390,100 C 400,105 405,100 410,50 C 412,10 418,175 420,180 C 422,185 427,88 435,100 C 450,118 465,92 485,100 C 510,100 520,100 535,100 C 545,100 550,105 555,40 C 557,-15 563,190 566,195 C 569,200 573,85 585,100 C 600,120 610,95 625,100 C 640,100 647,102 652,85 C 653,60 658,135 660,140 C 662,145 667,95 674,100 C 685,110 695,95 710,100 C 800,100 900,100 1000,100"
                  fill="none"
                />
              </svg>
            </div>
            <div className="rounded-full border border-zinc-700/80 bg-zinc-950/80 px-5 py-2 text-sm font-medium text-zinc-100 shadow-2xl shadow-black/30">
              正在重启中..
            </div>
          </div>
        </div>
      )}

      {toast.visible && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 bg-red-500/90 text-white px-4 py-2 rounded-full text-sm font-medium shadow-lg flex items-center gap-2 z-50 transition-opacity">
          <AlertTriangle className="w-4 h-4" />
          {toast.message}
        </div>
      )}

      <div
        ref={measureRef}
        className="absolute top-0 left-0 invisible pointer-events-none flex items-center pl-3 pr-[5px] h-16"
      >
        <div className="flex items-center gap-2 w-max">
          <Terminal className="w-6 h-6 shrink-0" />
          <h1 className="font-bold tracking-tight whitespace-nowrap">ADB 快速工具</h1>
        </div>
        <div className="w-8 h-8 shrink-0"></div>
      </div>

      <div
        style={{ width: isSidebarCollapsed ? 64 : expandedWidth }}
        className="bg-zinc-900 flex flex-col shrink-0 transition-all duration-300 ease-in-out border-r border-zinc-800 overflow-hidden"
      >
        <div
          className={`h-16 border-b border-zinc-800 flex items-center ${
            isSidebarCollapsed ? 'justify-center' : 'justify-between pl-3 pr-[5px]'
          }`}
        >
          {!isSidebarCollapsed && (
            <div className="flex items-center gap-2 overflow-hidden w-max">
              <Terminal className="w-6 h-6 text-emerald-500 shrink-0" />
              <h1 className="font-bold text-zinc-100 tracking-tight whitespace-nowrap">ADB 快速工具</h1>
            </div>
          )}
          <button
            onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
            className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 rounded-md transition-colors shrink-0"
            title={isSidebarCollapsed ? '展开菜单' : '收起菜单'}
          >
            <Menu className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
          {MAIN_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              title={isSidebarCollapsed ? tab.name : undefined}
              className={`w-full flex items-center ${isSidebarCollapsed ? 'justify-center px-0' : 'gap-3 px-3'} py-2.5 rounded-lg transition-colors text-sm font-medium truncate ${
                activeTab === tab.id ? 'bg-emerald-500/10 text-emerald-400' : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
              }`}
            >
              <tab.icon className="w-5 h-5 shrink-0" />
              {!isSidebarCollapsed && <span className="truncate">{tab.name}</span>}
            </button>
          ))}
        </nav>

        <div className={`p-4 border-t border-zinc-800 text-xs text-zinc-500 ${isSidebarCollapsed ? 'flex justify-center px-2' : ''}`}>
          {isSidebarCollapsed ? (
            <div
              title="要控制本地 USB 设备，请在本地执行 npm run dev 启动项目。"
              className="p-2 hover:bg-zinc-800 rounded-lg transition-colors cursor-help"
            >
              <AlertTriangle className="w-5 h-5 text-amber-500" />
            </div>
          ) : (
            <div className="flex items-start gap-2 bg-zinc-800/50 p-3 rounded-lg overflow-hidden min-w-[180px]">
              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <p className="whitespace-normal">
                要控制本地 USB 设备，请在本地执行 <code className="text-amber-400">npm run dev</code> 启动项目。
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 flex flex-col min-w-0">
        <div className="h-16 border-b border-zinc-800 bg-zinc-900/50 flex items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-zinc-400">目标设备:</span>
            <select
              value={selectedDevice}
              onChange={(e) => setSelectedDevice(e.target.value)}
              disabled={selectDisabled}
              className="bg-zinc-800 border border-zinc-700 text-zinc-200 text-sm rounded-md px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
            >
              {devices.length === 0 && <option value="all">{allDevicesLabel}</option>}
              {devices.length === 1 && (
                <option value={devices[0].id}>
                  {devices[0].displayName || devices[0].name || devices[0].id}
                </option>
              )}
              {devices.length > 1 && (
                <>
                  <option value="all">{allDevicesLabel}</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.displayName || d.name || d.id}
                    </option>
                  ))}
                </>
              )}
            </select>

            <button
              onClick={fetchDevices}
              className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 rounded-md transition-colors"
              title="刷新设备"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            <div className="w-px h-4 bg-zinc-700 mx-1"></div>

            <input
              type="text"
              value={connectAddress}
              onChange={(e) => setConnectAddress(e.target.value)}
              placeholder="IP:端口"
              className="bg-zinc-800 border border-zinc-700 text-zinc-200 text-sm rounded-md px-3 py-1.5 w-40 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
            />
            <button
              onClick={connectDevice}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-md transition-colors border border-zinc-700"
            >
              <Link className="w-3.5 h-3.5" /> 连接
            </button>
            <button
              onClick={disconnectDevice}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-md transition-colors border border-zinc-700"
            >
              <Unlink className="w-3.5 h-3.5" /> 断开
            </button>

            <div className="w-px h-4 bg-zinc-700 mx-1"></div>

            <button
              onClick={toggleScreenMirror}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors border ${
                showScreenMirror
                  ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                  : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border-zinc-700'
              }`}
            >
              <MonitorPlay className="w-3.5 h-3.5" /> 投屏
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={restartApp}
              disabled={isRestarting}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-200 text-sm font-medium rounded-md transition-colors border border-zinc-700"
              title="重启应用服务"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin' : ''}`} /> 重启
            </button>
            {showScreenMirror && (
              <>
                <div className="flex items-center gap-2 text-sm font-medium text-zinc-200 mr-2">
                  <MonitorPlay className="w-4 h-4" /> 实时投屏
                </div>
                <select
                  value={bitrate}
                  onChange={(e) => setBitrate(e.target.value)}
                  className="bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs rounded px-2 py-1.5 focus:outline-none"
                >
                  <option value="1000000">流畅 (1Mbps)</option>
                  <option value="2000000">标准 (2Mbps)</option>
                  <option value="4000000">高清 (4Mbps)</option>
                  <option value="8000000">超清 (8Mbps)</option>
                </select>
                <button
                  onClick={() => setIsCasting(!isCasting)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                    isCasting ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30' : 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30'
                  }`}
                >
                  {isCasting ? '停止' : '开始'}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex-1 flex min-h-0">
          <div className="flex-1 flex min-w-0">
            <div className="flex-1 flex flex-col min-w-0">
              <div className="flex-1 overflow-y-auto p-6 min-h-0">
                <div className="max-w-4xl mx-auto">
                  <div hidden={activeTab !== 'device'}>
                    <DeviceTab executeCommand={executeCommand} addLog={addLog} />
                  </div>
                  <div hidden={activeTab !== 'file'}>
                    <FileTab executeCommand={executeCommand} addLog={addLog} selectedDevice={selectedDevice} />
                  </div>
                  <div hidden={activeTab !== 'app'}>
                    <AppTab executeCommand={executeCommand} addLog={addLog} selectedDevice={selectedDevice} />
                  </div>
                  <div hidden={activeTab !== 'debug'}>
                    <DebugTab
                      executeCommand={executeCommand}
                      selectedDevice={selectedDevice}
                      startStream={startStream}
                      stopStream={stopStream}
                      isStreaming={!!activeStream}
                      addLog={addLog}
                      aiEnabled={aiEnabled}
                      setAiEnabled={setAiEnabled}
                      modelConfigs={modelConfigs}
                      selectedModelId={selectedModelId}
                      setSelectedModelId={setSelectedModelId}
                    />
                  </div>
                  <div hidden={activeTab !== 'model'}>
                    <ModelTab
                      modelConfigs={modelConfigs}
                      setModelConfigs={setModelConfigs}
                    />
                  </div>
                  <div hidden={activeTab !== 'utils'}>
                    <UtilsTab executeCommand={executeCommand} addLog={addLog} selectedDevice={selectedDevice} />
                  </div>
                  <div hidden={activeTab !== 'monkey'}>
                    <MonkeyTab executeCommand={executeCommand} addLog={addLog} selectedDevice={selectedDevice} />
                  </div>
                </div>
              </div>

              {!showScreenMirror && logPosition === 'bottom' && isLogsExpanded && (
                <div
                  className={`h-1 cursor-row-resize hover:bg-emerald-500/50 transition-colors z-10 shrink-0 ${
                    isDragging ? 'bg-emerald-500/50' : 'bg-zinc-800'
                  }`}
                  onMouseDown={() => setIsDragging(true)}
                />
              )}

              {!showScreenMirror && logPosition === 'bottom' && logsPanel}
            </div>

            {!showScreenMirror && logPosition === 'right' && isLogsExpanded && (
              <div
                className={`w-1 cursor-col-resize hover:bg-emerald-500/50 transition-colors z-10 shrink-0 ${
                  isDragging ? 'bg-emerald-500/50' : 'bg-zinc-800'
                }`}
                onMouseDown={() => setIsDragging(true)}
              />
            )}

            {!showScreenMirror && logPosition === 'right' && logsPanel}
          </div>

          {showScreenMirror && (
            <div className="w-[360px] border-l border-zinc-800 shrink-0 flex flex-col">
              <ScreenMirror
                selectedDevice={selectedDevice}
                isCasting={isCasting}
                bitrate={bitrate}
                addLog={addLog}
                showToast={showToast}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

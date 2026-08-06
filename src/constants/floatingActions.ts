export type FloatingAction = {
  id: string;
  name: string;
  shortName: string;
  command?: string;
  group: '按键控制' | '设备信息' | '设备操作' | '应用控制' | '日志与性能' | '实用工具';
  parameter?: 'apkPath' | 'packageName' | 'screenshotDir';
  hint?: string;
  danger?: boolean;
};

export const FLOATING_ACTIONS: FloatingAction[] = [
  { id: 'back', name: '返回', shortName: '返回', command: 'shell input keyevent 4', group: '按键控制' },
  { id: 'home', name: '主页', shortName: '主页', command: 'shell input keyevent 3', group: '按键控制' },
  { id: 'recent', name: '最近任务', shortName: '任务', command: 'shell input keyevent 187', group: '按键控制' },
  { id: 'power', name: '锁屏 / 唤醒', shortName: '电源', command: 'shell input keyevent 26', group: '按键控制' },
  { id: 'volume-up', name: '音量增加', shortName: '音量+', command: 'shell input keyevent 24', group: '按键控制' },
  { id: 'volume-down', name: '音量降低', shortName: '音量-', command: 'shell input keyevent 25', group: '按键控制' },
  { id: 'mute', name: '静音', shortName: '静音', command: 'shell input keyevent 164', group: '按键控制' },
  { id: 'properties', name: '获取全部属性', shortName: '属性', command: 'shell getprop', group: '设备信息' },
  { id: 'battery', name: '电池状态', shortName: '电池', command: 'shell dumpsys battery', group: '设备信息' },
  { id: 'cpu-info', name: 'CPU 信息', shortName: 'CPU', command: 'shell cat /proc/cpuinfo', group: '设备信息' },
  { id: 'memory-info', name: '内存信息', shortName: '内存', command: 'shell cat /proc/meminfo', group: '设备信息' },
  { id: 'storage-info', name: '存储信息', shortName: '存储', command: 'shell df -h', group: '设备信息' },
  { id: 'serial', name: '设备序列号', shortName: '序列号', command: 'get-serialno', group: '设备信息' },
  { id: 'reboot', name: '设备重启', shortName: '重启', command: 'reboot', group: '设备操作', danger: true },
  { id: 'bootloader', name: '重启到引导模式', shortName: '引导', command: 'reboot bootloader', group: '设备操作', danger: true },
  { id: 'recovery', name: '重启到恢复模式', shortName: '恢复', command: 'reboot recovery', group: '设备操作', danger: true },
  { id: 'shutdown', name: '设备关机', shortName: '关机', command: 'reboot -p', group: '设备操作', danger: true },
  { id: 'install-app', name: '安装应用', shortName: '安装', group: '应用控制', parameter: 'apkPath', hint: '使用应用控制中的 APK 路径' },
  { id: 'uninstall-app', name: '卸载应用', shortName: '卸载', group: '应用控制', parameter: 'packageName', hint: '使用应用控制中的当前包名', danger: true },
  { id: 'clear-app-data', name: '清除应用数据', shortName: '清数据', group: '应用控制', parameter: 'packageName', hint: '使用应用控制中的当前包名', danger: true },
  { id: 'force-stop-app', name: '强制停止应用', shortName: '强停', group: '应用控制', parameter: 'packageName', hint: '使用应用控制中的当前包名' },
  { id: 'logcat-export', name: '导出当前日志', shortName: '日志', command: 'logcat -d', group: '日志与性能' },
  { id: 'logcat-clear', name: '清空设备日志', shortName: '清日志', command: 'logcat -c', group: '日志与性能', danger: true },
  { id: 'top-processes', name: 'CPU 前十进程', shortName: '进程', command: 'shell top -n 10', group: '日志与性能' },
  { id: 'screenshot', name: '截图', shortName: '截图', group: '实用工具', parameter: 'screenshotDir', hint: '使用实用工具中的截图保存目录' },
];

export const FLOATING_ACTIONS_STORAGE_KEY = 'adb_floating_action_ids';
export const DEFAULT_FLOATING_ACTION_IDS = ['back', 'home', 'recent', 'power', 'mute'];
export const MAX_FLOATING_ACTIONS = 8;
export const FLOATING_APK_PATH_STORAGE_KEY = 'adb_floating_apk_path';
export const FLOATING_PACKAGE_NAME_STORAGE_KEY = 'adb_floating_package_name';
export const FLOATING_SCREENSHOT_DIR_STORAGE_KEY = 'adb_fast_tools_screenshot_save_dir';

const validActionIds = new Set(FLOATING_ACTIONS.map((action) => action.id));

export function loadFloatingActionIds(storage: Storage): string[] {
  try {
    const raw = storage.getItem(FLOATING_ACTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_FLOATING_ACTION_IDS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_FLOATING_ACTION_IDS;
    const ids = parsed
      .filter((id): id is string => typeof id === 'string' && validActionIds.has(id))
      .filter((id, index, values) => values.indexOf(id) === index)
      .slice(0, MAX_FLOATING_ACTIONS);
    return ids.length > 0 ? ids : DEFAULT_FLOATING_ACTION_IDS;
  } catch {
    return DEFAULT_FLOATING_ACTION_IDS;
  }
}

export function saveFloatingActionIds(storage: Storage, ids: string[]) {
  const safeIds = ids
    .filter((id) => validActionIds.has(id))
    .filter((id, index, values) => values.indexOf(id) === index)
    .slice(0, MAX_FLOATING_ACTIONS);
  storage.setItem(
    FLOATING_ACTIONS_STORAGE_KEY,
    JSON.stringify(safeIds.length > 0 ? safeIds : DEFAULT_FLOATING_ACTION_IDS)
  );
}

type ResolvedFloatingCommand =
  | { ok: true; command: string }
  | { ok: false; error: string };

const SAFE_LOCAL_PATH_RE = /^[^\r\n\0";&|`<>$]{1,4096}$/;
const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;

function timestampFileName() {
  const now = new Date();
  return `ADB_${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.png`;
}

export function resolveFloatingActionCommand(
  action: FloatingAction,
  storage: Storage
): ResolvedFloatingCommand {
  if (action.command) return { ok: true, command: action.command };

  if (action.parameter === 'apkPath') {
    const apkPath = (storage.getItem(FLOATING_APK_PATH_STORAGE_KEY) || '').trim();
    if (!apkPath.toLowerCase().endsWith('.apk') || !SAFE_LOCAL_PATH_RE.test(apkPath)) {
      return { ok: false, error: '请先在应用控制中选择有效 APK' };
    }
    return { ok: true, command: `install "${apkPath}"` };
  }

  if (action.parameter === 'packageName') {
    const packageName = (storage.getItem(FLOATING_PACKAGE_NAME_STORAGE_KEY) || '').trim();
    if (!PACKAGE_NAME_RE.test(packageName)) {
      return { ok: false, error: '请先在应用控制中选择有效包名' };
    }
    if (action.id === 'uninstall-app') return { ok: true, command: `uninstall ${packageName}` };
    if (action.id === 'clear-app-data') return { ok: true, command: `shell pm clear ${packageName}` };
    if (action.id === 'force-stop-app') return { ok: true, command: `shell am force-stop ${packageName}` };
  }

  if (action.parameter === 'screenshotDir') {
    const rawDir = (storage.getItem(FLOATING_SCREENSHOT_DIR_STORAGE_KEY) || '.').trim() || '.';
    if (!SAFE_LOCAL_PATH_RE.test(rawDir)) {
      return { ok: false, error: '请先在实用工具中设置有效保存目录' };
    }
    const separator = rawDir.endsWith('/') || rawDir.endsWith('\\') ? '' : '/';
    return {
      ok: true,
      command: `exec-out screencap -p > "${rawDir}${separator}${timestampFileName()}"`,
    };
  }

  return { ok: false, error: '该功能配置无效' };
}

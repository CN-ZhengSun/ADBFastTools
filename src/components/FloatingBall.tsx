import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type WheelEvent } from 'react';
import { executeAdb, getDevices } from '../services/adbApi';
import { Device } from '../types/adb';
import {
  FLOATING_ACTIONS,
  FLOATING_ACTIONS_STORAGE_KEY,
  loadFloatingActionIds,
  resolveFloatingActionCommand,
} from '../constants/floatingActions';

type Feedback = 'idle' | 'running' | 'success' | 'fail';

const CURRENT_ACTION_STORAGE_KEY = 'adb_floating_current_action_id';
const WHEEL_OFFSETS = [-2, -1, 0, 1, 2] as const;

declare global {
  interface Window {
    adbFloatingControl?: {
      setExpanded: (expanded: boolean) => void;
      moveTo: (x: number, y: number) => void;
      restoreMain: () => void;
    };
  }
}

function deviceLabel(device?: Device) {
  if (!device) return '未连接设备';
  return device.name || device.displayName || device.id;
}

export default function FloatingBall() {
  const [expanded, setExpanded] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceIndex, setDeviceIndex] = useState(0);
  const [selectedActionIds, setSelectedActionIds] = useState(() =>
    loadFloatingActionIds(window.localStorage)
  );
  const [actionIndex, setActionIndex] = useState(0);
  const [feedback, setFeedback] = useState<Feedback>('idle');
  const [message, setMessage] = useState('');
  const [contentVisible, setContentVisible] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelLockedRef = useRef(false);
  const expandedRef = useRef(false);
  const draggingRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number;
    startScreenX: number;
    startScreenY: number;
    offsetX: number;
    offsetY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const selectedActions = selectedActionIds
    .map((id) => FLOATING_ACTIONS.find((action) => action.id === id))
    .filter((action): action is (typeof FLOATING_ACTIONS)[number] => Boolean(action));
  const currentDevice = devices[deviceIndex];
  const action = selectedActions[actionIndex] || selectedActions[0];

  useEffect(() => {
    const storedActionId = window.localStorage.getItem(CURRENT_ACTION_STORAGE_KEY);
    const storedIndex = selectedActions.findIndex((item) => item.id === storedActionId);
    setActionIndex(storedIndex >= 0 ? storedIndex : 0);
  }, []);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== FLOATING_ACTIONS_STORAGE_KEY) return;
      const currentActionId = action?.id;
      const nextIds = loadFloatingActionIds(window.localStorage);
      setSelectedActionIds(nextIds);
      const nextIndex = currentActionId ? nextIds.indexOf(currentActionId) : -1;
      setActionIndex(nextIndex >= 0 ? nextIndex : 0);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [action?.id]);

  useEffect(() => {
    if (action) window.localStorage.setItem(CURRENT_ACTION_STORAGE_KEY, action.id);
  }, [action]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const result = await getDevices();
        if (!active) return;
        const available = (result.devices || []).filter((device) => device.state === 'device');
        setDevices(available);
        setDeviceIndex((current) => Math.min(current, Math.max(available.length - 1, 0)));
      } catch {
        if (active) setDevices([]);
      }
    };
    void refresh();
    const interval = window.setInterval(refresh, 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
    if (clickTimer.current) clearTimeout(clickTimer.current);
  }, []);

  const expandWindow = () => {
    if (draggingRef.current) return;
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
    collapseTimer.current = null;
    if (!expandedRef.current) {
      expandedRef.current = true;
      setExpanded(true);
      window.requestAnimationFrame(() => window.adbFloatingControl?.setExpanded(true));
    }
    setContentVisible(true);
  };

  const collapseWindow = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    if (!expandedRef.current) return;
    setContentVisible(false);
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
    collapseTimer.current = setTimeout(() => {
      collapseTimer.current = null;
      expandedRef.current = false;
      setExpanded(false);
      window.adbFloatingControl?.setExpanded(false);
    }, 360);
  };

  const handleBallMouseEnter = () => {
    if (draggingRef.current || expandedRef.current) return;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      expandWindow();
    }, 500);
  };

  const handleMouseLeave = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    if (feedback === 'running') return;
    collapseWindow();
  };

  const runAction = async () => {
    if (feedback === 'running') return;
    if (!currentDevice || !action) {
      setFeedback('fail');
      setMessage(!currentDevice ? 'No Device' : '未配置功能');
      setTimeout(() => setFeedback('idle'), 1500);
      return;
    }
    setFeedback('running');
    setMessage('');
    try {
      const resolved = resolveFloatingActionCommand(action, window.localStorage);
      if (resolved.ok === false) throw new Error(resolved.error);
      await executeAdb(resolved.command, currentDevice.id);
      setFeedback('success');
      setTimeout(() => setFeedback('idle'), 700);
    } catch (error) {
      setFeedback('fail');
      setMessage(error instanceof Error ? error.message : '执行失败');
      setTimeout(() => setFeedback('idle'), 1500);
    }
  };

  const handleClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (clickTimer.current) return;
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      void runAction();
    }, 220);
  };

  const handleDoubleClick = () => {
    if (clickTimer.current) clearTimeout(clickTimer.current);
    clickTimer.current = null;
    window.adbFloatingControl?.restoreMain();
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    draggingRef.current = true;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      offsetX: event.clientX,
      offsetY: event.clientY,
      moved: false,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(
      event.screenX - drag.startScreenX,
      event.screenY - drag.startScreenY
    ) < 4) return;
    drag.moved = true;
    window.adbFloatingControl?.moveTo(
      Math.round(event.screenX - drag.offsetX),
      Math.round(event.screenY - drag.offsetY)
    );
  };

  const handlePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.moved) suppressClickRef.current = true;
    dragRef.current = null;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleWheel = (event: WheelEvent) => {
    if (!expanded || feedback === 'running' || selectedActions.length < 2 || wheelLockedRef.current) return;
    event.preventDefault();
    wheelLockedRef.current = true;
    setActionIndex((current) =>
      (current + (event.deltaY > 0 ? 1 : -1) + selectedActions.length) % selectedActions.length
    );
    window.setTimeout(() => {
      wheelLockedRef.current = false;
    }, 100);
  };

  const wheelItems = selectedActions.length > 0
    ? WHEEL_OFFSETS.map((offset) => ({
        offset,
        action: selectedActions[
          (actionIndex + offset + selectedActions.length) % selectedActions.length
        ],
      }))
    : [];
  const deviceWheelItems = devices.length >= 3
    ? ([-1, 0, 1] as const).map((offset) => {
        const index = (deviceIndex + offset + devices.length) % devices.length;
        return { offset, index, device: devices[index] };
      })
    : devices.map((device, index) => ({
        offset: index - deviceIndex,
        index,
        device,
      }));

  return (
    <main
      className={`floating-shell ${expanded ? 'is-expanded' : ''} ${contentVisible ? 'is-content-visible' : ''}`}
      onMouseLeave={handleMouseLeave}
    >
      <div className="floating-device-compact" title={deviceLabel(currentDevice)}>
        {deviceLabel(currentDevice)}
      </div>
      <div className="floating-device-wheel" aria-label="选择目标设备">
        {deviceWheelItems.length === 0 ? (
          <div className="floating-device-empty">未连接设备</div>
        ) : deviceWheelItems.map(({ offset, index, device }) => (
          <button
            key={`${offset}-${device.id}`}
            className={`device-offset-${offset} ${offset === 0 ? 'is-current' : ''}`}
            onClick={() => setDeviceIndex(index)}
            title={`切换到 ${deviceLabel(device)}`}
          >
            {deviceLabel(device)}
          </button>
        ))}
      </div>

      <div className="floating-wheel" aria-label="悬浮窗功能轮盘">
        {wheelItems.map(({ offset, action: item }, slotIndex) => (
          <div
            key={`${offset}-${item.id}`}
            className={`floating-wheel-item wheel-offset-${Math.abs(offset)} ${offset === 0 ? 'is-current' : ''}`}
            style={{
              '--slot-index': slotIndex,
              '--reverse-slot-index': 4 - slotIndex,
            } as CSSProperties}
          >
            {item.name}
          </div>
        ))}
      </div>

      {message && feedback === 'fail' && <div className="floating-error">{message}</div>}
      <button
        className={`floating-ball is-${feedback}`}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseEnter={handleBallMouseEnter}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label={`${action?.name || '未配置功能'}，滚轮切换功能，双击恢复主窗口`}
        title={`${action?.name || '未配置功能'} · 滚轮切换 · 双击恢复`}
      >
        <span className="floating-ring" />
        <span className="floating-action-name">{action?.name || '--'}</span>
      </button>
    </main>
  );
}

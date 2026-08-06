import { useRef, useState } from 'react';
import type React from 'react';
import { executeAdb } from '../services/adbApi';
import { AddLogFn } from '../types/adb';

type DeviceSize = { width: number; height: number };
type InteractionState = { startX: number; startY: number; startTime: number; isDown: boolean };

const SAFE_INPUT_TEXT_RE = /^[A-Za-z0-9 .,!?:;@_+=/()#%-]{1,200}$/;

export function useDeviceInput({
  selectedDevice,
  addLog,
  showToast,
  deviceSize,
  videoRef,
}: {
  selectedDevice: string;
  addLog: AddLogFn;
  showToast: (msg: string) => void;
  deviceSize: DeviceSize | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
}) {
  const [inputText, setInputText] = useState('');
  const interactionRef = useRef<InteractionState | null>(null);
  const lastActionTime = useRef(0);

  const getCoordinates = (e: React.PointerEvent, video: HTMLVideoElement) => {
    const rect = video.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!video.videoWidth || !video.videoHeight) return null;

    const videoRatio = video.videoWidth / video.videoHeight;
    const elementRatio = rect.width / rect.height;

    let actualWidth = rect.width;
    let actualHeight = rect.height;
    let offsetX = 0;
    let offsetY = 0;

    if (elementRatio > videoRatio) {
      actualWidth = rect.height * videoRatio;
      offsetX = (rect.width - actualWidth) / 2;
    } else {
      actualHeight = rect.width / videoRatio;
      offsetY = (rect.height - actualHeight) / 2;
    }

    if (x < offsetX || x > offsetX + actualWidth || y < offsetY || y > offsetY + actualHeight) return null;

    return {
      percentX: (x - offsetX) / actualWidth,
      percentY: (y - offsetY) / actualHeight,
    };
  };

  const executeControl = (action: string, params: any, logMsg: string) => {
    const timeStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const devId = selectedDevice === 'all' ? 'all' : selectedDevice.substring(0, 8);
    const actionLabelMap: Record<string, string> = {
      tap: '点击',
      swipe: '滑动',
      keyevent: '按键',
      text: '文本',
    };
    const actionLabel = actionLabelMap[action] || action;

    let command = '';
    if (action === 'tap') command = `shell input tap ${params.x} ${params.y}`;
    else if (action === 'swipe') command = `shell input swipe ${params.startX} ${params.startY} ${params.endX} ${params.endY} ${params.duration}`;
    else if (action === 'keyevent') command = `shell input keyevent ${params.keycode}`;
    else if (action === 'text') {
      const text = String(params.text || '');
      if (!SAFE_INPUT_TEXT_RE.test(text)) {
        showToast('输入文本包含不支持的字符。');
        return;
      }
      command = `shell input text ${text.replace(/\s/g, '%s')}`;
    }

    const start = Date.now();
    executeAdb(command, selectedDevice)
      .then(() => {
        addLog(`[${timeStr}][${devId}][控制][${actionLabel}] ${logMsg} (${Date.now() - start}ms)`);
      })
      .catch((err) => showToast(`执行请求失败: ${err.message}`));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!videoRef.current) return;
    const coords = getCoordinates(e, videoRef.current);
    if (!coords) return;

    const width = deviceSize?.width || videoRef.current.videoWidth;
    const height = deviceSize?.height || videoRef.current.videoHeight;
    if (!width || !height) return;

    interactionRef.current = {
      startX: coords.percentX * width,
      startY: coords.percentY * height,
      startTime: Date.now(),
      isDown: true,
    };
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const now = Date.now();
    if (now - lastActionTime.current < 50) return;
    lastActionTime.current = now;

    if (!interactionRef.current || !interactionRef.current.isDown || !videoRef.current) return;

    const coords = getCoordinates(e, videoRef.current);
    if (!coords) {
      interactionRef.current.isDown = false;
      return;
    }

    const width = deviceSize?.width || videoRef.current.videoWidth;
    const height = deviceSize?.height || videoRef.current.videoHeight;
    if (!width || !height) {
      interactionRef.current.isDown = false;
      return;
    }

    const endX = coords.percentX * width;
    const endY = coords.percentY * height;
    const duration = Date.now() - interactionRef.current.startTime;
    const { startX, startY } = interactionRef.current;
    interactionRef.current.isDown = false;

    const distance = Math.hypot(endX - startX, endY - startY);

    if (distance < 15) {
      if (duration > 500) {
        const pressDuration = Math.min(Math.max(duration, 500), 2000);
        executeControl(
          'swipe',
          {
            startX: Math.round(startX),
            startY: Math.round(startY),
            endX: Math.round(startX),
            endY: Math.round(startY) + 1,
            duration: pressDuration,
          },
          `长按 ${Math.round(startX)}, ${Math.round(startY)}`
        );
      } else {
        executeControl('tap', { x: Math.round(startX), y: Math.round(startY) }, `点击 ${Math.round(startX)}, ${Math.round(startY)}`);
      }
    } else {
      const swipeDuration = Math.min(Math.max(duration, 100), 2000);
      executeControl(
        'swipe',
        {
          startX: Math.round(startX),
          startY: Math.round(startY),
          endX: Math.round(endX),
          endY: Math.round(endY),
          duration: swipeDuration,
        },
        `滑动 ${Math.round(startX)},${Math.round(startY)} -> ${Math.round(endX)},${Math.round(endY)}`
      );
    }
  };

  const handlePointerLeave = () => {
    if (interactionRef.current) interactionRef.current.isDown = false;
  };

  return {
    inputText,
    setInputText,
    executeControl,
    handlePointerDown,
    handlePointerUp,
    handlePointerLeave,
  };
}

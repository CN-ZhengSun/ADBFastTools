import { useEffect, useRef, useState } from 'react';
// @ts-ignore
import JMuxer from 'jmuxer';
import { executeAdb, openScreenrecordStream } from '../services/adbApi';

type DeviceSize = { width: number; height: number };

export function useScreenStream({
  isCasting,
  selectedDevice,
  bitrate,
}: {
  isCasting: boolean;
  selectedDevice: string;
  bitrate: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const jmuxerRef = useRef<any>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [deviceSize, setDeviceSize] = useState<DeviceSize | null>(null);

  useEffect(() => {
    if (!isCasting) return;
    executeAdb('shell wm size', selectedDevice)
      .then((data) => {
        if (!data.stdout) return;
        const overrideMatch = data.stdout.match(/Override size:\s*(\d+)x(\d+)/i);
        const physicalMatch = data.stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
        const match = overrideMatch || physicalMatch;
        if (match) {
          setDeviceSize({ width: parseInt(match[1]), height: parseInt(match[2]) });
        }
      })
      .catch(console.error);
  }, [isCasting, selectedDevice]);

  useEffect(() => {
    if (!isCasting) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      if (jmuxerRef.current) {
        jmuxerRef.current.destroy();
        jmuxerRef.current = null;
      }
      return;
    }

    let isActive = true;

    const startStream = async () => {
      if (!videoRef.current) return;

      jmuxerRef.current = new JMuxer({
        node: videoRef.current,
        mode: 'video',
        flushingTime: 0,
        fps: 60,
        debug: false,
        onError: function (data: any) {
          console.error('JMuxer error', data);
        },
      });

      const connect = async () => {
        if (!isActive) return;
        abortControllerRef.current = new AbortController();
        try {
          const res = await openScreenrecordStream(
            selectedDevice,
            bitrate,
            abortControllerRef.current.signal
          );
          if (!res.body) return;
          const reader = res.body.getReader();
          while (isActive) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && jmuxerRef.current) {
              jmuxerRef.current.feed({ video: value });
            }
          }
        } catch (e: any) {
          if (e.name !== 'AbortError') {
            console.error('Stream error', e);
          }
        }

        if (isActive) {
          setTimeout(connect, 500);
        }
      };

      connect();
    };

    startStream();

    return () => {
      isActive = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (jmuxerRef.current) {
        jmuxerRef.current.destroy();
        jmuxerRef.current = null;
      }
    };
  }, [isCasting, selectedDevice, bitrate]);

  return { videoRef, deviceSize };
}

import { useCallback, useEffect, useRef, useState } from "react";
import type { Frames } from "./Scene";
import type { Sample } from "./types";

export function useSimulationStream(
  id: string | null,
  apiBase: string,
  onFrame: (sample: Sample, series: Sample[]) => void,
  onStatus: (message: any) => void,
) {
  const frames = useRef<Frames>({
    previous: null,
    current: null,
    received: 0,
    dropped: 0,
  });
  const buffer = useRef<Sample[]>([]);
  const callbacks = useRef({ onFrame, onStatus });
  callbacks.current = { onFrame, onStatus };
  const socket = useRef<WebSocket | null>(null);
  const [connection, setConnection] = useState("disconnected");
  const [rate, setRate] = useState(0);
  const clear = useCallback(() => {
    frames.current = { previous: null, current: null, received: 0, dropped: 0 };
    buffer.current = [];
  }, []);
  const display = useCallback((sample: Sample | null) => {
    const f = frames.current;
    f.previous = f.current;
    f.current = sample;
    f.received = performance.now();
  }, []);
  const send = useCallback((controls: object) => {
    if (socket.current?.readyState !== WebSocket.OPEN) return false;
    socket.current.send(JSON.stringify({ controls }));
    return true;
  }, []);
  useEffect(() => {
    if (!id) {
      setConnection("disconnected");
      return;
    }
    let disposed = false,
      terminal = false,
      retry = 0,
      timer = 0;
    let ws: WebSocket | null = null,
      lastUi = 0,
      lastRate = performance.now(),
      count = 0;
    const connect = () => {
      if (disposed || terminal) return;
      setConnection(retry ? "reconnecting" : "connecting");
      ws = new WebSocket(
        apiBase.replace(/^http/, "ws") + "/ws/simulation/" + id,
      );
      socket.current = ws;
      ws.onopen = () => {
        retry = 0;
        setConnection("connected");
        // Recover a terminal result if the stream closed while the run finished.
        void fetch(apiBase + "/api/simulations/" + id)
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (
              !disposed &&
              data &&
              ["completed", "stopped", "error"].includes(data.status)
            ) {
              terminal = true;
              callbacks.current.onStatus(data);
            }
          })
          .catch(() => {});
      };
      ws.onmessage = (e) => {
        let m: any;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.type === "frame" && m.poses) {
          const now = performance.now();
          if (
            frames.current.current &&
            m.time_s <= frames.current.current.time_s
          )
            return;
          if (
            frames.current.current &&
            frames.current.renderedTime !== frames.current.current.time_s
          )
            frames.current.dropped++;
          display(m as Sample);
          buffer.current.push(m as Sample);
          if (buffer.current.length > 1200) buffer.current.shift();
          count++;
          if (now - lastRate >= 1000) {
            setRate(Math.round((count * 1000) / (now - lastRate)));
            lastRate = now;
            count = 0;
          }
          if (now - lastUi >= 250) {
            lastUi = now;
            callbacks.current.onFrame(m, [...buffer.current]);
          }
        } else if (m.status) {
          if (["completed", "stopped", "error"].includes(m.status)) {
            terminal = true;
            if (buffer.current.length)
              callbacks.current.onFrame(
                buffer.current[buffer.current.length - 1],
                [...buffer.current],
              );
          }
          callbacks.current.onStatus(m);
        }
      };
      ws.onclose = () => {
        if (disposed) return;
        setConnection("disconnected");
        if (!terminal) {
          retry++;
          timer = window.setTimeout(
            connect,
            Math.min(10000, 500 * 2 ** Math.min(retry - 1, 5)),
          );
        }
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
      }
      if (socket.current === ws) socket.current = null;
    };
  }, [id, apiBase, display]);
  return { frames, clear, display, send, connection, rate };
}

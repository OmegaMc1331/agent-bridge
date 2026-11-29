export const PROTOCOL = "agent-bridge.v1";

export function openSocket(path: string, token: string): WebSocket {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${scheme}//${window.location.host}${path}`, [PROTOCOL, `auth.${token}`]);
  socket.binaryType = "arraybuffer";
  return socket;
}

export function backoff(attempt: number, base = 250, max = 5000): number {
  return Math.min(max, base * 2 ** Math.min(attempt, 10));
}

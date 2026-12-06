import { io, type Socket } from 'socket.io-client';
import { z } from 'zod';

export const webSocketSmokeTimeout = 8_000;
export const webSocketSmokeOrigin = z.url({ protocol: /^https$/ }).refine(raw => {
  const { origin } = new URL(raw);
  return raw === origin || raw === origin + '/';
}).transform(raw => new URL(raw).origin);
export const webSocketSmokeToken = z.string().max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

export function webSocketSmokeClient(origin: string, webOrigin: string, accessToken: string) {
  return io(origin, {
    path: '/api/v1/chat/socket.io', transports: ['websocket'], autoConnect: false,
    reconnection: false, forceNew: true, timeout: webSocketSmokeTimeout, extraHeaders: { Origin: webOrigin },
    auth: { accessToken },
  });
}

export function openSmokeWebSocket(socket: Socket) {
  return new Promise<string>((resolve, reject) => {
    function clear() {
      clearTimeout(timer);
      socket.off('connect', connected);
      socket.off('connect_error', failed);
    }
    function connected() {
      const id = socket.id;
      if (!id || socket.io.engine.transport.name !== 'websocket') return failed();
      clear();
      resolve(id);
    }
    function failed() {
      clear();
      reject(new Error('The WebSocket connection did not open.'));
    }
    const timer = setTimeout(failed, webSocketSmokeTimeout);
    socket.once('connect', connected);
    socket.once('connect_error', failed);
    socket.connect();
  });
}

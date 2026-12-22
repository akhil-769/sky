/**
 * WebSocket to the SKY relay. Reconnects with jittered exponential backoff.
 * The access token goes in the first frame, never the URL. The socket is meant to
 * live only while the app is in the foreground: closing it in the background is how
 * SKY keeps "active now" honest and avoids background activity (Ghost Mode).
 */
import { API_BASE } from './api';

export type RelayFrame =
  // `from` is null for a sealed-sender envelope: the relay doesn't know who sent it.
  | { type: 'envelope'; id: string; from: string | null; kind: 'message' | 'receipt'; body: string; sent_at: number; expires_at: number }
  | { type: 'delivered'; id: string }
  | { type: 'typing'; from: string; on: boolean }
  | { type: 'revoked' }
  | { type: 'vibe'; id: string; from: string; pattern: string; at: number }
  | { type: 'security'; id: string; kind: 'device_linked' | 'device_revoked' | 'recovered'; device_name: string | null; at: number }
  // Groups (Phase 9): an MLS message for this device, or "re-read this roster / your invites".
  | { type: 'group'; id: string; group: string; kind: 'app' | 'commit' | 'welcome'; epoch: number; body: string; sent_at: number; expires_at: number }
  | { type: 'group_event'; group: string }
  | { type: 'group_invite' };

export type RelayStatus = 'offline' | 'connecting' | 'online';

const WS_URL = API_BASE.replace(/^http/, 'ws') + '/v1/ws';

export class Relay {
  private ws: WebSocket | null = null;
  private running = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private token: () => Promise<string>,
    private onFrame: (f: RelayFrame) => void,
    private onStatus: (s: RelayStatus) => void,
  ) {}

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop() {
    this.running = false;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.onStatus('offline');
  }

  /** Best effort: dropped silently if the socket isn't open (typing, acks). */
  send(frame: object): boolean {
    if (this.ws?.readyState !== 1) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private clearTimers() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.retryTimer = this.pingTimer = null;
  }

  private async connect() {
    if (!this.running) return;
    this.onStatus('connecting');
    let token: string;
    try {
      token = await this.token();
    } catch {
      return this.retry();
    }
    if (!this.running) return;
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
    ws.onmessage = (ev) => {
      let f: { type?: string };
      try {
        f = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (f.type === 'ready') {
        this.attempt = 0;
        this.onStatus('online');
        this.pingTimer = setInterval(() => this.send({ type: 'ping' }), 25_000);
      } else if (f.type === 'envelope' || f.type === 'delivered' || f.type === 'typing' || f.type === 'revoked' || f.type === 'vibe') {
        this.onFrame(f as RelayFrame);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      this.retry();
    };
    ws.onerror = () => ws.close();
  }

  private retry() {
    if (!this.running) return;
    this.onStatus('connecting');
    const base = Math.min(30_000, 1000 * 2 ** this.attempt++);
    this.retryTimer = setTimeout(() => this.connect(), base / 2 + Math.random() * (base / 2));
  }
}

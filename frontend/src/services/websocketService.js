import { WS_BASE_URL } from './api';

export class MeetingWebSocketClient {
  constructor(meetingId, { onMessage, onStatusChange, onError } = {}) {
    this.meetingId = meetingId;
    this.onMessage = onMessage;
    this.onStatusChange = onStatusChange;
    this.onError = onError;
    this.ws = null;
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.reconnectTimer = null;
  }

  connect() {
    if (!this.meetingId || this.ws) return;
    this.onStatusChange?.('connecting');
    try {
      const ws = new WebSocket(`${WS_BASE_URL}/ws/meetings/${encodeURIComponent(this.meetingId)}`);
      this.ws = ws;
      ws.onopen = () => {
        this.reconnectAttempts = 0;
        this.onStatusChange?.('connected');
      };
      ws.onmessage = (event) => {
        try {
          this.onMessage?.(JSON.parse(event.data));
        } catch {
          this.onError?.(new Error('Received a malformed live transcript message.'));
        }
      };
      ws.onerror = (err) => {
        this.onError?.(err);
      };
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        if (this.shouldReconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
          this.reconnectAttempts += 1;
          this.onStatusChange?.('reconnecting');
          const delay = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 15000);
          this.reconnectTimer = setTimeout(() => this.connect(), delay);
        } else {
          this.onStatusChange?.('disconnected');
        }
      };
    } catch (err) {
      this.ws = null;
      this.onStatusChange?.('disconnected');
      this.onError?.(err);
    }
  }

  disconnect() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onclose = null;
      ws.close();
    }
    this.onStatusChange?.('disconnected');
  }
}

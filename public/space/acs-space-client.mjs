// Same-origin browser client. Authentication is the existing ACS HttpOnly session cookie.
export class AcsSpaceClient extends EventTarget {
  constructor({
    base = "/api/v1/space",
    retryMs = 1000,
    edgeEnabled = false,
    edgeTicketUrl = "/api/v1/space/edge-ticket",
    fallbackSameOrigin = true,
  } = {}) {
    super();
    this.base = base.replace(/\/$/, "");
    this.retryMs = retryMs;
    this.edgeEnabled = edgeEnabled === true;
    this.edgeTicketUrl = edgeTicketUrl;
    this.fallbackSameOrigin = fallbackSameOrigin !== false;
    this.stopped = true;
    this.socket = null;
    this.subscription = null;
    this.retry = null;
    this.generation = 0;
    this.connecting = false;
    this.transportMode = "same-origin";
  }
  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
  async request(route, { method = "GET", body, signal } = {}) {
    const res = await fetch(this.base + "/" + route, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    // A proxy (nginx) answers 502/504 with an HTML page while VPS restarts:
    // keep the HTTP status instead of failing with a JSON syntax error.
    const raw = await res.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : {}; } catch (_e) {}
    if (!res.ok || data === null) {
      const e = new Error(data?.error || "http_" + res.status);
      e.status = res.status;
      e.detail = data || {};
      e.nonJson = data === null;
      if (e.nonJson || !data?.error) e.raw = raw.replace(/\s+/g, " ").slice(0, 200);   // SPACEMAP13: for the console
      throw e;
    }
    if (res.headers.has("x-acs-data-state"))
      data.transport = {
        ...(data.transport || {}),
        state: res.headers.get("x-acs-data-state"),
        compute_connected:
          res.headers.get("x-acs-compute-connected") === "true",
        snapshot_age_s: Number(res.headers.get("x-acs-snapshot-age-s")),
      };
    return data;
  }
  catalog({ q = "", group = "", after = 0, limit = 1000 } = {}) {
    return this.request(
      "catalog?" + new URLSearchParams({ q, group, after, limit }),
    );
  }
  overview() {
    return this.request("overview");
  }
  states(ids, options = {}) {
    return this.request("states", {
      method: "POST",
      body: { ids, ...options },
    });
  }
  track(id, options = {}) {
    return this.request("track", { method: "POST", body: { id, ...options } });
  }
  passes(id, options = {}) {
    return this.request("passes", { method: "POST", body: { id, ...options } });
  }
  subscribe(ids, { selected = [], observer = null, carrier_hz } = {}) {
    this.subscription = {
      op: "subscribe",
      ids,
      selected,
      observer,
      ...(carrier_hz == null ? {} : { carrier_hz }),
    };
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify(this.subscription));
    if (this.stopped) {
      this.stopped = false;
      this.connect();
    }
  }
  sameOriginWsUrl() {
    const url = new URL(this.base + "/ws", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url;
  }
  async edgeWsUrl() {
    if (!this.edgeEnabled) return null;
    const res = await fetch(this.edgeTicketUrl, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(data.error || "space_edge_ticket_failed");
      e.status = res.status;
      throw e;
    }
    const url = new URL(data.ws_url);
    if (url.protocol !== "wss:" || url.pathname !== "/api/v1/space/ws" ||
        typeof data.ticket !== "string" || data.ticket.length < 32) {
      throw new Error("space_edge_ticket_invalid");
    }
    url.searchParams.set("ticket", data.ticket);
    return url;
  }
  async connect() {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    const generation = ++this.generation;
    try {
      let url = null, mode = "same-origin";
      if (this.edgeEnabled) {
        try {
          url = await this.edgeWsUrl();
          mode = "edge";
        } catch (e) {
          this.emit("edge", { state: "unavailable", error: e.message });
          if (!this.fallbackSameOrigin) throw e;
        }
      }
      if (!url) url = this.sameOriginWsUrl();
      if (this.stopped || generation !== this.generation) return;
      const ws = new WebSocket(url);
      this.socket = ws;
      this.transportMode = mode;
      ws.onopen = () => {
        if (generation !== this.generation) return;
        this.emit("connection", { state: "connected", transport: mode });
        this.emit("edge", { state: mode === "edge" ? "direct" : "fallback", transport: mode });
        if (this.subscription) ws.send(JSON.stringify(this.subscription));
      };
      ws.onmessage = (e) => {
        if (generation !== this.generation) return;
        try {
          const m = JSON.parse(e.data);
          if (m.type === "world_state") {
            this.emit("state", m);
            this.emit("freshness", { ...(m.transport || {}), browser_transport: mode });
          } else this.emit(m.type || "message", m);
        } catch (_e) {
          this.emit("error", { error: "invalid_server_message" });
        }
      };
      ws.onclose = (e) => {
        if (generation !== this.generation) return;
        this.socket = null;
        this.emit("connection", { state: "disconnected", code: e.code, transport: mode });
        this.emit("freshness", {
          state: "stale",
          reason: "browser_disconnected",
          browser_transport: mode,
        });
        if (e.code === 4403) {
          this.stopped = true;
          return;
        }
        if (!this.stopped) {
          this.retry = setTimeout(
            () => this.connect(),
            this.retryMs + Math.random() * 500,
          );
        }
      };
      ws.onerror = () => this.emit("connection", { state: "error", transport: mode });
    } catch (e) {
      if (generation === this.generation) {
        this.emit("connection", { state: "error", error: e.message });
        if (!this.stopped) {
          this.retry = setTimeout(() => this.connect(), this.retryMs + Math.random() * 500);
        }
      }
    } finally {
      this.connecting = false;
    }
  }
  close() {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = null;
    this.connecting = false;
  }
}

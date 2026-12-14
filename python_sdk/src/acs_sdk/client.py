from __future__ import annotations

import asyncio
import http.cookiejar
import json
import os
from pathlib import Path
import ssl
import uuid
from typing import Any
from urllib import error, parse, request

from .errors import ACS2FARequired, ACSHTTPError


class ACSClient:
    """Safe HTTP client for ACS.

    The SDK exposes configuration, diagnostics and recovery. It intentionally
    does not expose raw PUN-9 register writes or a method that disables the
    safety lock.
    """

    def __init__(self, base_url: str, *, api_key: str | None = None, timeout: float = 30,
                 verify_tls: bool = True, user_agent: str = "acs-sdk/0.9.0.13"):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout
        self.user_agent = user_agent
        self.cookies = http.cookiejar.CookieJar()
        handlers: list[Any] = [request.HTTPCookieProcessor(self.cookies)]
        if not verify_tls:
            handlers.append(request.HTTPSHandler(context=ssl._create_unverified_context()))
        self.opener = request.build_opener(*handlers)

    @classmethod
    def from_env(cls, *, prefix: str = "ACS_", require_api_key: bool = False) -> "ACSClient":
        """Create a script/service client from environment variables.

        Supported values:
          ACS_BASE=https://radio.rtymirea.ru
          ACS_API_KEY=acs_...
          ACS_API_KEY_FILE=/run/secrets/acs-api-key
          ACS_TIMEOUT=30
          ACS_VERIFY_TLS=true

        ACS_API_KEY_FILE is preferred for systemd/cron/VPS services because the
        secret does not need to appear in the process environment or shell history.
        """
        base = str(os.getenv(prefix + "BASE") or "https://radio.rtymirea.ru").strip()
        inline = str(os.getenv(prefix + "API_KEY") or "").strip()
        key_file = str(os.getenv(prefix + "API_KEY_FILE") or "").strip()
        if inline and key_file:
            raise ValueError(f"{prefix}API_KEY and {prefix}API_KEY_FILE are mutually exclusive")
        api_key = inline or None
        if key_file:
            p = Path(key_file).expanduser()
            api_key = p.read_text(encoding="utf-8").strip()
            if not api_key:
                raise ValueError(f"{prefix}API_KEY_FILE is empty")
        if require_api_key and not api_key:
            raise ValueError(f"{prefix}API_KEY or {prefix}API_KEY_FILE is required")
        timeout = float(os.getenv(prefix + "TIMEOUT") or 30)
        verify_raw = str(os.getenv(prefix + "VERIFY_TLS") or "true").strip().lower()
        verify_tls = verify_raw not in {"0", "false", "no", "off"}
        return cls(base, api_key=api_key, timeout=timeout, verify_tls=verify_tls)

    def _request(self, method: str, path: str, body: Any = None, *, headers: dict[str, str] | None = None,
                 timeout: float | None = None) -> Any:
        url = self.base_url + (path if path.startswith("/") else "/" + path)
        payload = None
        final_headers = {"Accept": "application/json", "User-Agent": self.user_agent}
        if self.api_key:
            final_headers["Authorization"] = f"Bearer {self.api_key}"
        if isinstance(body, (bytes, bytearray, memoryview)):
            payload = bytes(body)
            final_headers["Content-Type"] = "application/octet-stream"
        elif body is not None:
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            final_headers["Content-Type"] = "application/json"
        final_headers.update(headers or {})
        req = request.Request(url, data=payload, method=method.upper(), headers=final_headers)
        try:
            with self.opener.open(req, timeout=timeout or self.timeout) as response:
                raw = response.read()
                if not raw:
                    return {}
                content_type = response.headers.get("Content-Type", "")
                if "json" in content_type or raw[:1] in (b"{", b"["):
                    return json.loads(raw.decode("utf-8"))
                return raw
        except error.HTTPError as exc:
            raw = exc.read()
            try:
                parsed = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception:
                parsed = {"message": raw.decode("utf-8", errors="replace")}
            err = str(parsed.get("error") or parsed.get("message") or exc.reason)
            raise ACSHTTPError(exc.code, err, parsed, exc.headers.get("X-Request-ID")) from exc
        except error.URLError as exc:
            raise ACSHTTPError(0, "connection_failed", {"message": str(exc.reason)}) from exc

    @staticmethod
    def _with_query(path: str, **params: Any) -> str:
        clean = {k: v for k, v in params.items() if v is not None}
        if not clean:
            return path
        return path + ("&" if "?" in path else "?") + parse.urlencode(clean, doseq=True)

    def health(self) -> Any:
        return self._request("GET", "/api/health")

    def ready(self) -> Any:
        return self._request("GET", "/api/ready")

    def status(self) -> Any:
        return self._request("GET", "/api/status")

    def full_health(self) -> Any:
        return self._request("GET", "/api/health/full")

    def ha_status(self) -> Any:
        return self._request("GET", "/api/ha/status")

    def permissions_catalog(self) -> Any:
        return self._request("GET", "/api/permissions/catalog")

    def hub_sessions(self) -> Any:
        return self._request("GET", "/api/hub/sessions")

    def login(self, username: str, password: str) -> Any:
        out = self._request("POST", "/api/login", {"username": username, "password": password})
        if out.get("twofa_required"):
            raise ACS2FARequired(str(out["challenge_id"]), out.get("email_hint"), bool(out.get("test_mode")))
        return out

    def verify_2fa(self, challenge_id: str, code: str) -> Any:
        return self._request("POST", "/api/login/verify", {"challenge_id": challenge_id, "code": code})

    def logout(self) -> Any:
        return self._request("POST", "/api/logout", {})

    def me(self) -> Any:
        return self._request("GET", "/api/me")

    def change_password(self, current_password: str, new_password: str) -> Any:
        return self._write("POST", "/api/change-password",
                           {"current_password": current_password, "new_password": new_password}, None)

    def compatibility(self) -> Any:
        return self._request("GET", "/api/v1/config/compatibility")

    def devices(self) -> Any:
        """Configuration-plane device list (legacy SDK behavior, preserved)."""
        return self._request("GET", "/api/v1/config/devices")

    def config_devices(self) -> Any:
        """Explicit alias for the configuration-plane device list."""
        return self.devices()

    def registered_devices(self) -> Any:
        """User-facing ACS device registry used by the admin UI."""
        return self._request("GET", "/api/devices/")

    def device(self, device_id: str) -> Any:
        return self._request("GET", f"/api/devices/{parse.quote(device_id)}")

    def create_device(self, device_type: str, name: str | None = None, *,
                      device_id: str | None = None, location: str | None = None,
                      parent_hub_id: str | None = None) -> Any:
        body = {
            "device_type": device_type,
            "name": name,
            "id": device_id,
            "location": location,
            "parent_hub_id": parent_hub_id,
        }
        return self._write("POST", "/api/devices/", body, None)

    def update_device(self, device_id: str, **changes: Any) -> Any:
        return self._write("PATCH", f"/api/devices/{parse.quote(device_id)}", changes, None)

    def delete_device(self, device_id: str) -> Any:
        return self._write("DELETE", f"/api/devices/{parse.quote(device_id)}", {}, None)

    def rotate_device_key(self, device_id: str) -> Any:
        return self._write("POST", f"/api/devices/{parse.quote(device_id)}/rotate-key", {}, None)

    def device_state(self, device_id: str) -> Any:
        return self._request("GET", f"/api/devices/{parse.quote(device_id)}/state")

    def hub_status(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}/status")

    def hub_config(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}")

    def hub_draft(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}/draft")

    def validate_config(self, device_id: str, candidate: dict[str, Any], *, base_revision: int | None = None) -> Any:
        body: dict[str, Any] = {"candidate": candidate}
        if base_revision is not None:
            body["base_revision"] = base_revision
        return self._request("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/validate", body)

    def save_draft(self, device_id: str, candidate: dict[str, Any], *, base_revision: int | None = None,
                   idempotency_key: str | None = None) -> Any:
        body: dict[str, Any] = {"candidate": candidate}
        if base_revision is not None:
            body["base_revision"] = base_revision
        return self._write("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/draft", body, idempotency_key)

    def apply_draft(self, device_id: str, *, expected_revision: int | None = None,
                    idempotency_key: str | None = None) -> Any:
        body = {"expected_revision": expected_revision} if expected_revision is not None else {}
        return self._write("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/apply", body, idempotency_key, 60)

    def diagnostics(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}/diagnostics", timeout=45)

    def runtime(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}/runtime")

    def history(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}/history")

    def rollback(self, device_id: str, revision: int, *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/rollback",
                           {"revision": revision}, idempotency_key, 60)

    def recovery_health(self, device_id: str) -> Any:
        return self._request("GET", f"/api/v1/config/devices/{parse.quote(device_id)}/recovery/health", timeout=45)

    def recovery_backup(self, device_id: str, *, reason: str = "sdk", idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/recovery/backup",
                           {"reason": reason}, idempotency_key, 90)


    def recovery_export(self, device_id: str, payload: dict[str, Any] | None = None,
                        *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/recovery/export",
                           payload or {}, idempotency_key, 90)

    def recovery_import(self, device_id: str, payload: dict[str, Any],
                        *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/config/devices/{parse.quote(device_id)}/recovery/import",
                           payload, idempotency_key, 90)

    # ── Control V2: physical antenna posts ────────────────────
    @staticmethod
    def _control_path(path: str, *, post_id: str = "post2", device_id: str | None = None) -> str:
        if post_id not in {"post1", "post2"}:
            raise ValueError("post_id must be 'post1' or 'post2'")
        return ACSClient._with_query("/api/v2/control" + path, post_id=post_id, device_id=device_id)

    def control_posts(self, *, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v2/control/posts", post_id="post2", device_id=device_id))

    def control_state(self, *, post_id: str = "post2", device_id: str | None = None) -> Any:
        return self._request("GET", self._control_path("/state", post_id=post_id, device_id=device_id))

    def control_command(self, command_id: int | str) -> Any:
        return self._request("GET", f"/api/v2/control/command/{parse.quote(str(command_id))}")

    def control_take(self, *, post_id: str = "post2", device_id: str | None = None,
                     override: bool = False) -> Any:
        return self._write("POST", self._control_path("/take", post_id=post_id, device_id=device_id),
                           {"override": bool(override)}, None)

    def control_release(self, *, post_id: str = "post2", device_id: str | None = None) -> Any:
        return self._write("POST", self._control_path("/release", post_id=post_id, device_id=device_id),
                           {}, None)

    def control_move(self, *, post_id: str = "post2", device_id: str | None = None,
                     az_arcsec: int | None = None, el_arcsec: int | None = None,
                     speed_percent: int = 50, coordinate_domain: str = "cuac_raw") -> Any:
        targets: dict[str, int] = {}
        if az_arcsec is not None:
            targets["az"] = int(az_arcsec)
        if el_arcsec is not None:
            targets["el"] = int(el_arcsec)
        if not targets:
            raise ValueError("az_arcsec or el_arcsec is required")
        if coordinate_domain not in {"cuac_raw", "physical"}:
            raise ValueError("coordinate_domain must be 'cuac_raw' or 'physical'")
        return self._write("POST", self._control_path("/move", post_id=post_id, device_id=device_id),
                           {"targets": targets, "speed_percent": int(speed_percent),
                            "coordinate_domain": coordinate_domain}, None)

    def control_move_degrees(self, *, post_id: str = "post2", device_id: str | None = None,
                             az: float | None = None, el: float | None = None,
                             speed_percent: int = 50) -> Any:
        return self.control_move(
            post_id=post_id, device_id=device_id,
            az_arcsec=None if az is None else round(float(az) * 3600),
            el_arcsec=None if el is None else round(float(el) * 3600),
            speed_percent=speed_percent, coordinate_domain="physical",
        )

    def control_relative(self, axis: str, delta_deg: float, *, post_id: str = "post2",
                         device_id: str | None = None, speed_percent: int = 50) -> Any:
        return self._write("POST", self._control_path("/relative", post_id=post_id, device_id=device_id),
                           {"axis": axis, "delta_deg": float(delta_deg),
                            "speed_percent": int(speed_percent)}, None)

    def control_timed(self, axis: str, direction: int, duration_ms: int, *,
                      post_id: str = "post2", device_id: str | None = None,
                      speed_percent: int = 10) -> Any:
        return self._write("POST", self._control_path("/timed", post_id=post_id, device_id=device_id),
                           {"axis": axis, "direction": int(direction),
                            "duration_ms": int(duration_ms), "speed_percent": int(speed_percent)}, None)

    def control_manual(self, *, post_id: str = "post2", device_id: str | None = None,
                       az_direction: int = 0, az_speed_percent: int = 0,
                       el_direction: int = 0, el_speed_percent: int = 0,
                       deadman_ms: int = 750) -> Any:
        axes = {
            "az": {"direction": int(az_direction), "speed_percent": int(az_speed_percent)},
            "el": {"direction": int(el_direction), "speed_percent": int(el_speed_percent)},
        }
        return self._write("POST", self._control_path("/manual", post_id=post_id, device_id=device_id),
                           {"axes": axes, "deadman_ms": int(deadman_ms)}, None)

    def control_stop_axis(self, axis: str, *, post_id: str = "post2",
                          device_id: str | None = None) -> Any:
        return self._write("POST", self._control_path("/stop-axis", post_id=post_id, device_id=device_id),
                           {"axis": axis}, None)

    def control_stop_all(self, *, post_id: str = "post2", device_id: str | None = None) -> Any:
        return self._write("POST", self._control_path("/stop-all", post_id=post_id, device_id=device_id),
                           {}, None)

    def control_tuning(self, axis: str, parameters: dict[str, float | int], *,
                       post_id: str = "post2", device_id: str | None = None) -> Any:
        return self._write("POST", self._control_path("/tuning", post_id=post_id, device_id=device_id),
                           {"axis": axis, "parameters": parameters}, None)

    # ── Antenna / control ─────────────────────────────────────
    def antenna_state(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/antenna/state", device_id=device_id))

    def antenna_queue(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/antenna/queue", device_id=device_id))

    def antenna_history(self, device_id: str | None = None, *, limit: int | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/antenna/history", device_id=device_id, limit=limit))

    def antenna_control(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/antenna/control", device_id=device_id))

    def take_control(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/control/take", device_id=device_id), {}, None)

    def release_control(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/control/release", device_id=device_id), {}, None)

    def move(self, az: float, el: float, *, device_id: str | None = None,
             mode: str = "queued", idempotency_key: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/move", device_id=device_id),
                           {"az": az, "el": el, "mode": mode}, idempotency_key)

    def move_relative(self, d_az: float, d_el: float, *, device_id: str | None = None,
                      mode: str = "queued", idempotency_key: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/move_relative", device_id=device_id),
                           {"d_az": d_az, "d_el": d_el, "mode": mode}, idempotency_key)

    def goto_zero(self, *, device_id: str | None = None, mode: str = "queued") -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/goto_zero", device_id=device_id),
                           {"mode": mode}, None)

    def motion_state(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/antenna/motion", device_id=device_id))

    def jog(self, axis: str, direction: int, *, speed_percent: int = 1,
            duration_ms: int = 200, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/jog", device_id=device_id),
                           {"axis": axis, "direction": direction, "speed_percent": speed_percent,
                            "duration_ms": duration_ms}, None)

    def stop(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/stop", device_id=device_id), {}, None)

    def park(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/park", device_id=device_id), {}, None)

    def home(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/home", device_id=device_id), {}, None)

    def emergency_stop(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/emergency_stop", device_id=device_id), {}, None)

    def emergency_reset(self, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/emergency_reset", device_id=device_id), {}, None)

    def cancel_queue_item(self, command_id: int, *, device_id: str | None = None) -> Any:
        return self._write("DELETE", self._with_query(f"/api/v1/antenna/queue/{command_id}", device_id=device_id), {}, None)

    # ── Tracking / scanning ────────────────────────────────────
    def tracking_sessions(self, *, device_id: str | None = None, status: str | None = None,
                          limit: int = 50) -> Any:
        return self._request("GET", self._with_query("/api/v1/tracking/sessions",
                                                     device_id=device_id, status=status, limit=limit))

    def tracking_preview(self, target_type: str) -> Any:
        return self._request("GET", self._with_query("/api/v1/tracking/preview", target_type=target_type))

    def start_tracking(self, target_type: str, *, target_params: dict[str, Any] | None = None,
                       duration_sec: int = 3600, step_sec: int = 5,
                       device_id: str | None = None) -> Any:
        path = self._with_query("/api/v1/tracking/start", device_id=device_id)
        return self._write("POST", path, {"target_type": target_type, "target_params": target_params,
                                         "duration_sec": duration_sec, "step_sec": step_sec}, None)

    def stop_tracking(self, session_id: int) -> Any:
        return self._write("POST", f"/api/v1/tracking/sessions/{session_id}/stop", {}, None)

    def current_tracking(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/tracking/current", device_id=device_id))

    def scanning_sessions(self, *, device_id: str | None = None, status: str | None = None,
                          limit: int = 50) -> Any:
        return self._request("GET", self._with_query("/api/v1/scanning/sessions",
                                                     device_id=device_id, status=status, limit=limit))

    def scanning_preview(self, *, center_az: float, center_el: float, width: float,
                         height: float, step: float) -> Any:
        return self._request("GET", self._with_query("/api/v1/scanning/preview",
                                                     center_az=center_az, center_el=center_el,
                                                     width=width, height=height, step=step))

    def start_scanning(self, *, center_az: float, center_el: float, width: float,
                       height: float, step: float, dwell_sec: float,
                       device_id: str | None = None) -> Any:
        path = self._with_query("/api/v1/scanning/start", device_id=device_id)
        return self._write("POST", path, {"center_az": center_az, "center_el": center_el,
                                         "width": width, "height": height, "step": step,
                                         "dwell_sec": dwell_sec}, None)

    def stop_scanning(self, session_id: int) -> Any:
        return self._write("POST", f"/api/v1/scanning/sessions/{session_id}/stop", {}, None)

    def current_scanning(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/scanning/current", device_id=device_id))

    # ── Scheduling / bookings ─────────────────────────────────
    def schedule_list(self, *, status: str | None = None, device_id: str | None = None,
                      from_ts: int | None = None, to_ts: int | None = None, limit: int = 100) -> Any:
        return self._request("GET", self._with_query("/api/v1/schedule",
                                                     status=status, device_id=device_id,
                                                     **{"from": from_ts, "to": to_ts, "limit": limit}))

    def schedule_get(self, task_id: int) -> Any:
        return self._request("GET", f"/api/v1/schedule/{task_id}")

    def schedule_create(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/schedule", payload, None)

    def schedule_cancel(self, task_id: int) -> Any:
        return self._write("POST", f"/api/v1/schedule/{task_id}/cancel", {}, None)

    def schedule_delete(self, task_id: int) -> Any:
        return self._write("DELETE", f"/api/v1/schedule/{task_id}", {}, None)

    def booking_config(self) -> Any:
        return self._request("GET", "/api/v1/bookings/config")

    def bookings(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/bookings", **query))

    def current_booking(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/bookings/current", device_id=device_id))

    def create_booking(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/bookings", payload, None)

    def extend_booking(self, booking_id: int, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/bookings/{booking_id}/extend", payload, None)

    def delete_booking(self, booking_id: int) -> Any:
        return self._write("DELETE", f"/api/v1/bookings/{booking_id}", {}, None)

    # ── Cameras / PTZ ─────────────────────────────────────────
    def cameras(self) -> Any:
        return self._request("GET", "/api/cameras/")

    def update_cameras(self, cameras: list[dict[str, Any]], *, replace: bool = False) -> Any:
        return self._write("PATCH", "/api/cameras/", {"cameras": cameras, "replace": replace}, None)

    def delete_camera(self, camera_id: str) -> Any:
        return self._write("DELETE", f"/api/cameras/{parse.quote(camera_id)}", {}, None)

    def camera_stream_url(self, camera_id: str) -> str:
        return f"/api/cameras/{parse.quote(camera_id)}/stream"

    def nvr(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/cameras/nvr", device_id=device_id))

    def nvr_stream_url(self, channel: int, *, profile: str = "main") -> str:
        return self._with_query(f"/api/cameras/nvr/{int(channel)}/stream", profile=profile)

    def nvr_ptz(self, channel: int, action: str, *, speed: int = 50,
                timeout_ms: int = 3000, device_id: str | None = None) -> Any:
        path = self._with_query(f"/api/cameras/nvr/{int(channel)}/ptz", device_id=device_id)
        return self._write("POST", path, {"action": action, "speed": speed, "timeout_ms": timeout_ms}, None)

    def long_exposure_capture(self, *, exposure_sec: float = 5, gain: float = 4,
                              device_id: str | None = None) -> Any:
        path = self._with_query("/api/cameras/longexp/capture", device_id=device_id)
        return self._write("POST", path, {"exposure_sec": exposure_sec, "gain": gain}, None)

    def long_exposure_result(self, request_id: str) -> Any:
        return self._request("GET", f"/api/cameras/longexp/result/{parse.quote(request_id)}")

    # ── SDR / data ────────────────────────────────────────────
    def sdr_capabilities(self, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/sdr/capabilities", device_id=device_id))

    def sdr_tune(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/sdr/tune", device_id=device_id), payload, None)

    def sdr_profile(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/sdr/profile", device_id=device_id), payload, None)

    def sdr_diagnostics(self, payload: dict[str, Any] | None = None,
                        *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/sdr/diagnostics", device_id=device_id),
                           payload or {}, None)

    def sdr_record_start(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/sdr/record/start", device_id=device_id),
                           payload, None)

    def sdr_record_stop(self, payload: dict[str, Any] | None = None,
                        *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/sdr/record/stop", device_id=device_id),
                           payload or {}, None)

    def sdr_recordings(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/sdr/recordings", **query))

    def sdr_storage_status(self) -> Any:
        return self._request("GET", "/api/v1/sdr/storage/status")

    def datasets(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/datasets", **query))

    def dataset(self, dataset_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/data/{parse.quote(str(dataset_id))}")

    def data_projects(self) -> Any:
        return self._request("GET", "/api/v1/data/projects")

    def data_streams(self) -> Any:
        return self._request("GET", "/api/v1/data/streams")

    # ── Scripts / Research / compute ──────────────────────────
    def scripts(self) -> Any:
        return self._request("GET", "/api/v1/scripts")

    def script(self, script_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/scripts/{parse.quote(str(script_id))}")

    def run_script(self, script_id: int | str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/scripts/{parse.quote(str(script_id))}/run", payload or {}, None, 90)

    def script_run(self, run_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/scripts/runs/{parse.quote(str(run_id))}")

    def research_profile(self) -> Any:
        return self._request("GET", "/api/v1/research/profile")

    def research_nodes(self) -> Any:
        return self._request("GET", "/api/v1/research/nodes")

    def research_readiness(self) -> Any:
        return self._request("GET", "/api/v1/research/readiness")

    def research_resources(self) -> Any:
        return self._request("GET", "/api/v1/research/processor/resources")

    def research_run(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/research/processors/run", payload, None, 90)

    def research_job(self, job_id: str) -> Any:
        return self._request("GET", f"/api/v1/research/processor-jobs/{parse.quote(job_id)}")

    # ── Wi-Fi Gateway ─────────────────────────────────────────
    def wifi_overview(self) -> Any:
        return self._request("GET", "/api/v1/wifi/overview")

    def wifi_auth_status(self) -> Any:
        return self._request("GET", "/api/v1/wifi/auth-status")

    def wifi_sso_settings(self) -> Any:
        return self._request("GET", "/api/v1/wifi/sso-settings")

    def update_wifi_sso_settings(self, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", "/api/v1/wifi/sso-settings", payload, None)

    def wifi_sessions(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/wifi/sessions", **query))

    def terminate_wifi_session(self, session_id: int | str, *, reason: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/wifi/sessions/{parse.quote(str(session_id))}/terminate",
                           {"reason": reason}, None)

    def wifi_devices(self, *, limit: int | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/wifi/devices", limit=limit))

    def wifi_device_block(self, mac: str, blocked: bool = True) -> Any:
        action = "block" if blocked else "unblock"
        return self._write("POST", f"/api/v1/wifi/devices/{parse.quote(mac)}/{action}", {}, None)

    def wifi_policies(self) -> Any:
        return self._request("GET", "/api/v1/wifi/policies")

    def wifi_access_codes(self, *, limit: int | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/wifi/access-codes", limit=limit))

    def create_wifi_access_code(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/wifi/access-codes", payload, None)

    def revoke_wifi_access_code(self, code_id: int | str) -> Any:
        return self._write("POST", f"/api/v1/wifi/access-codes/{parse.quote(str(code_id))}/revoke", {}, None)

    # ── Users / API keys / mail / backups ─────────────────────
    def users(self) -> Any:
        return self._request("GET", "/api/users/")

    def user(self, user_id: int) -> Any:
        return self._request("GET", f"/api/users/{user_id}")

    def create_user(self, username: str, password: str, *, email: str,
                    preset: str = "viewer", full_name: str | None = None) -> Any:
        return self._write("POST", "/api/users/", {
            "username": username, "password": password, "email": email,
            "preset": preset, "full_name": full_name,
        }, None)

    def update_user(self, user_id: int, **changes: Any) -> Any:
        return self._write("PATCH", f"/api/users/{user_id}", changes, None)

    def apply_user_preset(self, user_id: int, preset: str) -> Any:
        return self._write("POST", f"/api/users/{user_id}/apply-preset", {"preset": preset}, None)

    def api_keys(self) -> Any:
        return self._request("GET", "/api/apikeys/")

    def create_api_key(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/apikeys/", payload, None)

    def revoke_api_key(self, key_id: int, *, reason: str | None = None) -> Any:
        return self._write("POST", f"/api/apikeys/{key_id}/revoke", {"reason": reason}, None)

    def rotate_api_key(self, key_id: int) -> Any:
        return self._write("POST", f"/api/apikeys/{key_id}/rotate", {}, None)

    def mail_settings(self) -> Any:
        return self._request("GET", "/api/settings/mail")

    def update_mail_settings(self, *, host: str | None = None, port: int | None = None,
                             secure: bool | None = None, user: str | None = None,
                             password: str | None = None, from_addr: str | None = None,
                             test_mode: bool | None = None) -> Any:
        body = {
            "host": host, "port": port, "secure": secure, "user": user,
            "password": password, "from": from_addr, "test_mode": test_mode,
        }
        return self._write("PATCH", "/api/settings/mail",
                           {k: v for k, v in body.items() if v is not None}, None)

    def verify_mail(self) -> Any:
        return self._write("POST", "/api/settings/mail/verify", {}, None)

    def test_mail(self, to: str) -> Any:
        return self._write("POST", "/api/settings/mail/test", {"to": to}, None)

    def backups(self) -> Any:
        return self._request("GET", "/api/v1/backups")

    def create_backup(self) -> Any:
        return self._write("POST", "/api/v1/backups", {}, None, 90)

    # ── Alerts / nodes / VMs ──────────────────────────────────
    def alerts(self) -> Any:
        return self._request("GET", "/api/v1/alerts")

    def acknowledge_alert(self, alert_id: int | str) -> Any:
        return self._write("POST", f"/api/v1/alerts/{parse.quote(str(alert_id))}/ack", {}, None)

    def node_profiles(self) -> Any:
        return self._request("GET", "/api/v1/node-control/profiles")

    def nodes(self) -> Any:
        return self._request("GET", "/api/v1/node-control/nodes")

    def node(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}")

    def node_vms(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vms")

    def create_vm(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vms",
                           payload, None, 90)

    def vm_action(self, node_id: str, name: str, action: str, **extra: Any) -> Any:
        body = {"action": action, **extra}
        return self._write("POST",
                           f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vms/{parse.quote(name)}/action",
                           body, None, 90)

    def vm_requests(self) -> Any:
        return self._request("GET", "/api/v1/node-control/vm-requests")

    def create_vm_request(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vm-requests",
                           payload, None)

    # ── MISSION2 unified observation workflow ──────────────────
    def missions(self, *, status: str | None = None, mine: bool = False, limit: int = 100) -> Any:
        params = {"limit": str(limit)}
        if status: params["status"] = status
        if mine: params["mine"] = "1"
        return self._request("GET", "/api/v1/missions?" + parse.urlencode(params))

    def mission(self, mission_id: int) -> Any:
        return self._request("GET", f"/api/v1/missions/{mission_id}")

    def create_mission(self, payload: dict[str, Any], *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", "/api/v1/missions", payload, idempotency_key)

    def mission_preflight(self, mission_id: int, *, now: bool = False) -> Any:
        suffix = "?now=1" if now else ""
        return self._request("GET", f"/api/v1/missions/{mission_id}/preflight{suffix}")

    def plan_mission(self, mission_id: int, *, ensure_booking: bool = True, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/plan", {"ensure_booking": ensure_booking}, idempotency_key)

    def start_mission(self, mission_id: int, *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/start", {}, idempotency_key)

    def cancel_mission(self, mission_id: int, *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/cancel", {}, idempotency_key)

    def complete_mission(self, mission_id: int, *, notes: str | None = None, result: dict[str, Any] | None = None, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/complete", {"notes": notes, "result": result}, idempotency_key)

    def link_mission_resource(self, mission_id: int, kind: str, ref_id: int | str, *, meta: dict[str, Any] | None = None, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/links", {"kind": kind, "ref_id": ref_id, "meta": meta}, idempotency_key)

    def add_mission_note(self, mission_id: int, text: str, *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/notes", {"text": text}, idempotency_key)

    def mission_report(self, mission_id: int, *, refresh: bool = False) -> Any:
        suffix = "?refresh=1" if refresh else ""
        return self._request("GET", f"/api/v1/missions/{mission_id}/report{suffix}")

    def mission_templates(self) -> Any:
        return self._request("GET", "/api/v1/missions/templates")

    def create_mission_template(self, payload: dict[str, Any], *, idempotency_key: str | None = None) -> Any:
        return self._write("POST", "/api/v1/missions/templates", payload, idempotency_key)

    def clone_mission(self, mission_id: int, *, start_at: int | None = None, name: str | None = None, idempotency_key: str | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{mission_id}/clone", {"start_at": start_at, "name": name}, idempotency_key)

    def mission_replay(self, mission_id: int) -> Any:
        return self._request("GET", f"/api/v1/missions/{mission_id}/replay")

    def station_timeline(self, *, since: int | None = None, limit: int = 200, device_id: str | None = None) -> Any:
        params: dict[str, Any] = {"limit": limit}
        if since is not None: params["since"] = since
        if device_id: params["device_id"] = device_id
        return self._request("GET", "/api/v1/missions/station-timeline?" + parse.urlencode(params))

    # ── SDKCOVERAGE1 B172: complete user/service API wrappers ──
    # Low-level antenna motion. These methods keep the server-side safety model;
    # payloads are passed to the documented HTTP endpoints without bypass helpers.
    def motion_move_to(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/move_to", device_id=device_id), payload, None)

    def motion_move_axis_to(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/move_axis_to", device_id=device_id), payload, None)

    def motion_step(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/step", device_id=device_id), payload, None)

    def motion_hold(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/hold", device_id=device_id), payload, None)

    def motion_cancel(self, payload: dict[str, Any] | None = None, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/cancel", device_id=device_id), payload or {}, None)

    def motion_self_test(self, payload: dict[str, Any] | None = None, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/self_test", device_id=device_id), payload or {}, None, 90)

    def motion_track_start(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/track/start", device_id=device_id), payload, None)

    def motion_track_update(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/track/update", device_id=device_id), payload, None)

    def motion_track_stop(self, payload: dict[str, Any] | None = None, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/track/stop", device_id=device_id), payload or {}, None)

    def motion_scan_start(self, payload: dict[str, Any], *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/scan/start", device_id=device_id), payload, None)

    def motion_scan_pause(self, payload: dict[str, Any] | None = None, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/scan/pause", device_id=device_id), payload or {}, None)

    def motion_scan_resume(self, payload: dict[str, Any] | None = None, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/scan/resume", device_id=device_id), payload or {}, None)

    def motion_scan_stop(self, payload: dict[str, Any] | None = None, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/motion/scan/stop", device_id=device_id), payload or {}, None)

    def pause_queue(self, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/pause", device_id=device_id), {}, None)

    def resume_queue(self, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/resume", device_id=device_id), {}, None)

    def clear_queue(self, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/antenna/clear", device_id=device_id), {}, None)

    def tracking_session(self, session_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/tracking/sessions/{parse.quote(str(session_id))}")

    def scanning_session(self, session_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/scanning/sessions/{parse.quote(str(session_id))}")

    # Mission helpers not previously exposed as named methods.
    def update_mission(self, mission_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/missions/{parse.quote(str(mission_id))}", payload, None)

    def delete_mission_template(self, template_id: int | str) -> Any:
        return self._write("DELETE", f"/api/v1/missions/templates/{parse.quote(str(template_id))}", {}, None)

    def mission_to_template(self, mission_id: int | str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/missions/{parse.quote(str(mission_id))}/template", payload or {}, None)

    # Camera binary response.
    def long_exposure_image(self, capture_id: int | str) -> bytes:
        return self._request("GET", f"/api/cameras/longexp/image/{parse.quote(str(capture_id))}")

    # SDR extended operations.
    def sdr_scan_devices(self, *, device_id: str | None = None) -> Any:
        return self._write("POST", self._with_query("/api/v1/sdr/devices/scan", device_id=device_id), {}, None, 60)

    def sdr_command(self, command_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/sdr/commands/{parse.quote(str(command_id))}")

    def sdr_backup_status(self, *, device_id: str | None = None) -> Any:
        return self._request("GET", self._with_query("/api/v1/sdr/backup/status", device_id=device_id))

    def sdr_recording_days(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/sdr/recordings/days", **query))

    def sdr_recording_day(self, date: str, **query: Any) -> Any:
        return self._request("GET", self._with_query(f"/api/v1/sdr/recordings/days/{parse.quote(date)}", **query))

    def sdr_recording_chunk(self, chunk_path: str) -> bytes:
        safe = "/".join(parse.quote(x, safe="") for x in str(chunk_path).split("/") if x)
        return self._request("GET", f"/api/v1/sdr/recordings/chunks/{safe}")

    def sdr_export_sigmf(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/sdr/recordings/export-sigmf", payload, None, 90)

    def sdr_recording_download(self, **query: Any) -> bytes:
        return self._request("GET", self._with_query("/api/v1/sdr/recordings/download", **query))

    def sdr_recording_day_download(self, date: str, **query: Any) -> bytes:
        return self._request("GET", self._with_query(f"/api/v1/sdr/recordings/days/{parse.quote(date)}/download", **query))

    def sdr_backup_retry(self, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", "/api/v1/sdr/backup/retry", payload or {}, None, 90)

    # Datasets / data registry. Dataset upload is a raw request body by server contract.
    def upload_dataset(self, data: bytes, *, name: str = "upload.bin", kind: str | None = None) -> Any:
        path = self._with_query("/api/v1/datasets/upload", name=name, kind=kind)
        return self._write("POST", path, data, None, 120)

    def download_dataset(self, dataset_id: int | str) -> bytes:
        return self._request("GET", f"/api/v1/datasets/{parse.quote(str(dataset_id))}/download")

    def delete_dataset(self, dataset_id: int | str) -> Any:
        return self._write("DELETE", f"/api/v1/datasets/{parse.quote(str(dataset_id))}", {}, None)

    def data_objects(self, *, scope: str = "visible", project_id: int | None = None, limit: int = 500) -> Any:
        return self._request("GET", self._with_query("/api/v1/data/", scope=scope, project_id=project_id, limit=limit))

    def data_users(self) -> Any:
        return self._request("GET", "/api/v1/data/users")

    def create_data_project(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/data/projects", payload, None)

    def update_data_project(self, project_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/data/projects/{parse.quote(str(project_id))}", payload, None)

    def data_project_shares(self, project_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/data/projects/{parse.quote(str(project_id))}/shares")

    def set_data_project_share(self, project_id: int | str, user_id: int | str, access: str = "read") -> Any:
        return self._write("PUT", f"/api/v1/data/projects/{parse.quote(str(project_id))}/share/{parse.quote(str(user_id))}", {"access": access}, None)

    def remove_data_project_share(self, project_id: int | str, user_id: int | str) -> Any:
        return self._write("DELETE", f"/api/v1/data/projects/{parse.quote(str(project_id))}/share/{parse.quote(str(user_id))}", {}, None)

    def create_data_stream(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/data/streams", payload, None)

    def stream_subscriptions(self) -> Any:
        return self._request("GET", "/api/v1/data/streams/subscriptions")

    def create_stream_subscription(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/data/streams/subscriptions", payload, None)

    def delete_stream_subscription(self, subscription_id: int | str) -> Any:
        return self._write("DELETE", f"/api/v1/data/streams/subscriptions/{parse.quote(str(subscription_id))}", {}, None)

    def download_data_object(self, data_id: int | str) -> bytes:
        return self._request("GET", f"/api/v1/data/{parse.quote(str(data_id))}/download")

    def update_data_object(self, data_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/data/{parse.quote(str(data_id))}", payload, None)

    def data_object_shares(self, data_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/data/{parse.quote(str(data_id))}/shares")

    def set_data_object_share(self, data_id: int | str, user_id: int | str, access: str = "read") -> Any:
        return self._write("PUT", f"/api/v1/data/{parse.quote(str(data_id))}/share/{parse.quote(str(user_id))}", {"access": access}, None)

    def remove_data_object_share(self, data_id: int | str, user_id: int | str) -> Any:
        return self._write("DELETE", f"/api/v1/data/{parse.quote(str(data_id))}/share/{parse.quote(str(user_id))}", {}, None)

    # Script library / research.
    def create_script(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/scripts/", payload, None)

    def update_script(self, script_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/scripts/{parse.quote(str(script_id))}", payload, None)

    def script_data_settings(self, script_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/scripts/{parse.quote(str(script_id))}/data-settings")

    def update_script_data_settings(self, script_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PUT", f"/api/v1/scripts/{parse.quote(str(script_id))}/data-settings", payload, None)

    def script_version(self, script_id: int | str, version: int | str) -> Any:
        return self._request("GET", f"/api/v1/scripts/{parse.quote(str(script_id))}/versions/{parse.quote(str(version))}")

    def delete_script(self, script_id: int | str) -> Any:
        return self._write("DELETE", f"/api/v1/scripts/{parse.quote(str(script_id))}", {}, None)

    def resume_script_run(self, run_id: int | str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/scripts/runs/{parse.quote(str(run_id))}/resume", payload or {}, None)

    def script_runs(self, script_id: int | str, **query: Any) -> Any:
        return self._request("GET", self._with_query(f"/api/v1/scripts/{parse.quote(str(script_id))}/runs", **query))

    def research_contract(self) -> Any:
        return self._request("GET", "/api/v1/research/contract")

    def research_storage(self) -> Any:
        return self._request("GET", "/api/v1/research/storage")

    def cleanup_research_storage(self, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", "/api/v1/research/storage/cleanup", payload or {}, None, 90)

    def research_artifact(self, job_id: int | str, artifact_path: str) -> bytes:
        safe = "/".join(parse.quote(x, safe="") for x in str(artifact_path).split("/") if x)
        return self._request("GET", f"/api/v1/research/processor-jobs/{parse.quote(str(job_id))}/artifacts/{safe}")

    # Wi-Fi extended.
    def wifi_gateways(self) -> Any:
        return self._request("GET", "/api/v1/wifi/gateways")

    def update_wifi_policy(self, policy_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/wifi/policies/{parse.quote(str(policy_id))}", payload, None)

    def wifi_audit(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/wifi/audit", **query))

    # Node-control extended.
    def apply_node_profile(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/profile", payload, None, 60)

    def update_node_services(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("PUT", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/services", payload, None, 60)

    def node_service_action(self, node_id: str, component: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/services/{parse.quote(component)}", payload, None, 60)

    def node_network(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/network")

    def node_storage(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/storage")

    def update_node_storage(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("PUT", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/storage", payload, None, 90)

    def node_data_flow(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/data-flow")

    def update_node_data_flow(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("PUT", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/data-flow", payload, None, 90)

    def node_sync_now(self, node_id: str) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/sync-now", {}, None, 60)

    def node_files(self, node_id: str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/files/list", payload or {}, None, 60)

    def node_file_operation(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/files/", payload, None, 90)

    def node_operations(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/operations")

    def node_operation(self, node_id: str, operation_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/operations/{parse.quote(str(operation_id))}")

    def probe_node(self, node_id: str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/probe", payload or {}, None, 60)

    def node_processes(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/processes")

    def run_node_process(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/processes/run", payload, None, 90)

    def run_node_script(self, node_id: str, script_id: int | str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/scripts/{parse.quote(str(script_id))}/run", payload or {}, None, 90)

    def node_vm_storage(self, node_id: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vm-storage")

    def migrate_vm_storage(self, node_id: str, payload: dict[str, Any]) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vm-storage/migrate", payload, None, 120)

    def prune_vm_templates(self, node_id: str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vm-templates/prune", payload or {}, None, 120)

    def approve_vm_request(self, request_id: int | str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/node-control/vm-requests/{parse.quote(str(request_id))}/approve", payload or {}, None, 90)

    def reject_vm_request(self, request_id: int | str, payload: dict[str, Any] | None = None) -> Any:
        return self._write("POST", f"/api/v1/node-control/vm-requests/{parse.quote(str(request_id))}/reject", payload or {}, None)

    def update_vm(self, node_id: str, name: str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vms/{parse.quote(name)}", payload, None, 90)

    def vm_emergency_credentials(self, node_id: str, name: str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/vms/{parse.quote(name)}/emergency-credentials")

    def node_operation_secret(self, node_id: str, operation_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/node-control/nodes/{parse.quote(node_id)}/operations/{parse.quote(str(operation_id))}/secret")

    # Users / API keys / backups / alerts.
    def user_ips(self, user_id: int | str) -> Any:
        return self._request("GET", f"/api/users/{parse.quote(str(user_id))}/ips")

    def reset_user_password(self, user_id: int | str, new_password: str) -> Any:
        return self._write("POST", f"/api/users/{parse.quote(str(user_id))}/reset-password", {"new_password": new_password}, None)

    def delete_user(self, user_id: int | str) -> Any:
        return self._write("DELETE", f"/api/users/{parse.quote(str(user_id))}", {}, None)

    def user_permissions(self, user_id: int | str) -> Any:
        return self._request("GET", f"/api/users/{parse.quote(str(user_id))}/permissions")

    def set_user_permissions(self, user_id: int | str, permissions: list[str]) -> Any:
        return self._write("PUT", f"/api/users/{parse.quote(str(user_id))}/permissions", {"permissions": permissions}, None)

    def grant_user_permission(self, user_id: int | str, permission: str) -> Any:
        return self._write("POST", f"/api/users/{parse.quote(str(user_id))}/permissions/{parse.quote(permission)}", {}, None)

    def revoke_user_permission(self, user_id: int | str, permission: str) -> Any:
        return self._write("DELETE", f"/api/users/{parse.quote(str(user_id))}/permissions/{parse.quote(permission)}", {}, None)

    def api_key(self, key_id: int | str) -> Any:
        return self._request("GET", f"/api/apikeys/{parse.quote(str(key_id))}")

    def update_api_key(self, key_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/apikeys/{parse.quote(str(key_id))}", payload, None)

    def delete_api_key(self, key_id: int | str) -> Any:
        return self._write("DELETE", f"/api/apikeys/{parse.quote(str(key_id))}", {}, None)

    def download_backup(self, name: str) -> bytes:
        return self._request("GET", f"/api/v1/backups/{parse.quote(name)}/download")

    def delete_backup(self, name: str) -> Any:
        return self._write("DELETE", f"/api/v1/backups/{parse.quote(name)}", {}, None)

    def recent_alerts(self, *, limit: int = 100) -> Any:
        return self._request("GET", self._with_query("/api/v1/alerts/recent", limit=limit))

    def create_alert(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/alerts/", payload, None)

    # Logs, compute workers, experiments, update-control.
    def audit_log(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/logs/audit", **query))

    def hub_logs(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/logs/hub", **query))

    def action_logs(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/logs/actions", **query))

    def log_categories(self) -> Any:
        return self._request("GET", "/api/v1/logs/categories")

    def compute_astronomy(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/compute/astronomy", payload, None)

    def compute_scan_plan(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/compute/scan_plan", payload, None)

    def compute_sandbox(self) -> Any:
        return self._request("GET", "/api/v1/compute/sandbox")

    def compute_artifact(self, job_id: int | str, name: str) -> bytes:
        return self._request("GET", f"/api/v1/compute/jobs/{parse.quote(str(job_id))}/artifacts/{parse.quote(name)}")

    def compute_workers(self) -> Any:
        return self._request("GET", "/api/v1/compute/workers")

    def managed_compute_workers(self) -> Any:
        return self._request("GET", "/api/v1/compute-workers/")

    def create_compute_worker(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/compute-workers/", payload, None)

    def update_compute_worker(self, worker_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PATCH", f"/api/v1/compute-workers/{parse.quote(str(worker_id))}", payload, None)

    def rotate_compute_worker_token(self, worker_id: int | str) -> Any:
        return self._write("POST", f"/api/v1/compute-workers/{parse.quote(str(worker_id))}/rotate-token", {}, None)

    def experiments(self, **query: Any) -> Any:
        return self._request("GET", self._with_query("/api/v1/experiments/", **query))

    def create_experiment(self, payload: dict[str, Any]) -> Any:
        return self._write("POST", "/api/v1/experiments/", payload, None)

    def experiment(self, experiment_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/experiments/{parse.quote(str(experiment_id))}")

    def experiment_files(self, experiment_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/experiments/{parse.quote(str(experiment_id))}/files")

    def experiment_file(self, experiment_id: int | str, data_id: int | str) -> bytes:
        return self._request("GET", f"/api/v1/experiments/{parse.quote(str(experiment_id))}/files/{parse.quote(str(data_id))}/download")

    def experiment_export(self, experiment_id: int | str) -> bytes:
        return self._request("GET", f"/api/v1/experiments/{parse.quote(str(experiment_id))}/export.zip")

    def experiment_api_manifest(self, experiment_id: int | str) -> Any:
        return self._request("GET", f"/api/v1/experiments/{parse.quote(str(experiment_id))}/api-manifest")

    def set_experiment_acl(self, experiment_id: int | str, user_id: int | str, payload: dict[str, Any]) -> Any:
        return self._write("PUT", f"/api/v1/experiments/{parse.quote(str(experiment_id))}/acl/{parse.quote(str(user_id))}", payload, None)

    def self_update_status(self) -> Any:
        return self._request("GET", "/api/v1/self-update/status")

    def self_update_check(self) -> Any:
        return self._write("POST", "/api/v1/self-update/check", {}, None)

    def raw(self, method: str, path: str, body: Any = None, *, headers: dict[str, str] | None = None) -> Any:
        if not path.startswith("/api/"):
            raise ValueError("raw() is restricted to /api/ paths")
        return self._request(method, path, body, headers=headers)

    def _write(self, method: str, path: str, body: Any, idempotency_key: str | None,
               timeout: float | None = None) -> Any:
        key = idempotency_key or str(uuid.uuid4())
        return self._request(method, path, body, headers={
            "Idempotency-Key": key,
            "X-Request-ID": str(uuid.uuid4()),
        }, timeout=timeout)


class AsyncACSClient:
    """Async facade for ACSClient.

    Every public callable on the synchronous client is exposed automatically and
    executed in a worker thread, so new SDK methods stay in sync.
    """

    def __init__(self, *args: Any, **kwargs: Any):
        self.sync = ACSClient(*args, **kwargs)

    def __getattr__(self, name: str) -> Any:
        attr = getattr(self.sync, name)
        if not callable(attr):
            return attr

        async def call(*args: Any, **kwargs: Any) -> Any:
            return await asyncio.to_thread(attr, *args, **kwargs)
        return call

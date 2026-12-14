from __future__ import annotations

import time
from typing import Any
from urllib.parse import quote, urlencode


class HubControlClient:
    """High-level ACS HUB administration client.

    All methods use the public VPS API. The SDK never talks to a HUB agent
    directly, never exposes the HUB bearer token, and never provides arbitrary
    shell execution. Server-side RBAC and the HUB allowlists remain authoritative.
    """

    def __init__(self, client: Any):
        self.client = client

    @staticmethod
    def _q(value: Any) -> str:
        return quote(str(value), safe="")

    def profiles(self) -> Any:
        return self.client._request("GET", "/api/v1/node-control/profiles")

    def nodes(self) -> Any:
        return self.client._request("GET", "/api/v1/node-control/nodes")

    def node(self, node_id: str) -> Any:
        return self.client._request("GET", f"/api/v1/node-control/nodes/{self._q(node_id)}")

    def set_profile(self, node_id: str, profile: str) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/profile",
            {"profile": profile},
        )

    def set_services(self, node_id: str, services: dict[str, str]) -> Any:
        return self.client._request(
            "PUT",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/services",
            {"services": dict(services)},
        )

    def service_action(self, node_id: str, component: str, action: str) -> Any:
        if action not in {"start", "stop", "restart"}:
            raise ValueError("action must be start, stop or restart")
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/services/{self._q(component)}",
            {"action": action},
        )

    def network(self, node_id: str) -> Any:
        return self.client._request("GET", f"/api/v1/node-control/nodes/{self._q(node_id)}/network")

    def storage(self, node_id: str) -> Any:
        return self.client._request("GET", f"/api/v1/node-control/nodes/{self._q(node_id)}/storage")

    def set_storage(
        self,
        node_id: str,
        *,
        hot_root: str | None = None,
        dataset_root: str | None = None,
        research_result_root: str | None = None,
        sync_policy: str | None = None,
        retention_after_verified_sync_hours: int | None = None,
        min_free_gb: float | None = None,
        sync_pressure_free_gb: float | None = None,
    ) -> Any:
        body: dict[str, Any] = {}
        for key, value in {
            "hot_root": hot_root,
            "dataset_root": dataset_root,
            "research_result_root": research_result_root,
            "sync_policy": sync_policy,
            "retention_after_verified_sync_hours": retention_after_verified_sync_hours,
            "min_free_gb": min_free_gb,
            "sync_pressure_free_gb": sync_pressure_free_gb,
        }.items():
            if value is not None:
                body[key] = value
        return self.client._request(
            "PUT",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/storage",
            body,
        )

    def data_flow(self, node_id: str) -> Any:
        return self.client._request(
            "GET",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/data-flow",
        )

    def set_data_flow(
        self,
        node_id: str,
        *,
        dataset_target: str | None = None,
        research_target: str | None = None,
        sync_policy: str | None = None,
        retention_after_verified_sync_hours: int | None = None,
    ) -> Any:
        body: dict[str, Any] = {}
        for key, value in {
            "dataset_target": dataset_target,
            "research_target": research_target,
            "sync_policy": sync_policy,
            "retention_after_verified_sync_hours": retention_after_verified_sync_hours,
        }.items():
            if value is not None:
                body[key] = value
        return self.client._request(
            "PUT",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/data-flow",
            body,
        )

    def sync_now(self, node_id: str) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/sync-now",
            {},
        )

    def list_files(self, node_id: str, path: str) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/files/list",
            {"path": path},
        )

    def mkdir(self, node_id: str, path: str, *, parents: bool = True, exist_ok: bool = True) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/files/mkdir",
            {"path": path, "parents": parents, "exist_ok": exist_ok},
        )

    def move(self, node_id: str, src: str, dst: str) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/files/move",
            {"src": src, "dst": dst},
        )

    def copy(self, node_id: str, src: str, dst: str, *, dirs_exist_ok: bool = False) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/files/copy",
            {"src": src, "dst": dst, "dirs_exist_ok": dirs_exist_ok},
        )

    def delete(self, node_id: str, path: str, *, recursive: bool = False) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/files/delete",
            {"path": path, "recursive": recursive, "confirm": "delete"},
        )

    def operations(self, node_id: str, *, status: str | None = None, limit: int = 100) -> Any:
        params: dict[str, Any] = {"limit": int(limit)}
        if status:
            params["status"] = status
        return self.client._request(
            "GET",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/operations?{urlencode(params)}",
        )

    def operation(self, node_id: str, operation_id: str) -> Any:
        return self.client._request(
            "GET",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/operations/{self._q(operation_id)}",
        )

    def wait_operation(
        self,
        node_id: str,
        operation_id: str,
        *,
        timeout: float = 120,
        poll_interval: float = 1.0,
    ) -> Any:
        deadline = time.monotonic() + max(0.1, float(timeout))
        while True:
            row = self.operation(node_id, operation_id)
            op = row.get("operation", row)
            if op.get("status") in {"done", "failed", "rejected", "cancelled"}:
                return row
            if time.monotonic() >= deadline:
                raise TimeoutError(f"operation {operation_id} did not finish in {timeout}s")
            time.sleep(max(0.1, float(poll_interval)))

    def run_script(
        self,
        node_id: str,
        script_id: int,
        *,
        resources: dict[str, Any] | None = None,
        dataset_ids: list[int] | None = None,
    ) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/scripts/{int(script_id)}/run",
            {"resources": resources or {}, "dataset_ids": dataset_ids or []},
        )

    def processes(self, node_id: str, *, limit: int = 50) -> Any:
        return self.client._request(
            "GET",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/processes?limit={int(limit)}",
        )

    def run_process(
        self,
        node_id: str,
        script_id: int,
        *,
        resources: dict[str, Any] | None = None,
        dataset_ids: list[int] | None = None,
    ) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/processes/run",
            {
                "script_id": int(script_id),
                "resources": resources or {},
                "dataset_ids": dataset_ids or [],
            },
        )

    def vm_requests(
        self,
        *,
        node_id: str | None = None,
        status: str | None = None,
        limit: int = 200,
    ) -> Any:
        params: dict[str, Any] = {"limit": int(limit)}
        if node_id:
            params["node_id"] = node_id
        if status:
            params["status"] = status
        return self.client._request("GET", "/api/v1/node-control/vm-requests?" + urlencode(params))

    def request_vm(
        self,
        node_id: str,
        *,
        name: str,
        template: str,
        vcpus: int = 2,
        memory_mb: int = 2048,
        disk_gb: int = 20,
        autostart: bool = False,
    ) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/vm-requests",
            {
                "name": name,
                "template": template,
                "vcpus": int(vcpus),
                "memory_mb": int(memory_mb),
                "disk_gb": int(disk_gb),
                "autostart": bool(autostart),
            },
        )

    def approve_vm(self, request_id: str) -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/vm-requests/{self._q(request_id)}/approve",
            {},
        )

    def reject_vm(self, request_id: str, *, reason: str = "") -> Any:
        return self.client._request(
            "POST",
            f"/api/v1/node-control/vm-requests/{self._q(request_id)}/reject",
            {"reason": reason},
        )

    def vm_action(
        self,
        node_id: str,
        name: str,
        action: str,
        *,
        delete_disk: bool = False,
    ) -> Any:
        if action not in {"start", "stop", "shutdown", "reboot", "delete"}:
            raise ValueError("unsupported VM action")
        body: dict[str, Any] = {"action": action}
        if action == "delete":
            body["delete_disk"] = bool(delete_disk)
            body["confirm"] = "delete-vm"
        return self.client._request(
            "POST",
            f"/api/v1/node-control/nodes/{self._q(node_id)}/vms/{self._q(name)}/action",
            body,
        )

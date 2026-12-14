#!/usr/bin/env python3
"""Configure an existing Space receiver or web service; never print key material."""
import argparse
import datetime
import json
import os
import secrets
import shutil
from pathlib import Path


def save(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        shutil.copy2(path, path.with_name(path.name + ".meteor-backup-" + stamp))
    temp = path.with_name(path.name + ".meteor.tmp")
    with temp.open("w", encoding="utf-8") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())
    os.chmod(temp, 0o600)
    os.replace(temp, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--create-key-file", type=Path)
    ap.add_argument("--role", choices=["compute", "web"])
    ap.add_argument("--key-file", type=Path)
    ap.add_argument("--data-dir", type=Path)
    ap.add_argument("--archive-root", type=Path)
    ap.add_argument("--python", default="python" if os.name == "nt" else "python3")
    ap.add_argument("--rtl-sdr", default="rtl_sdr")
    ap.add_argument("--satdump", default="satdump")
    ap.add_argument("--dialect", choices=["v1", "v2"], default="v1")
    ap.add_argument("--device", default="0")
    ap.add_argument("--gain", type=float, default=35)
    ap.add_argument("--ppm", type=int, default=0)
    ap.add_argument("--hub-endpoint")
    ap.add_argument("--env-file", type=Path)
    args = ap.parse_args()
    if args.create_key_file:
        path = args.create_key_file.resolve()
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(secrets.token_urlsafe(48) + "\n")
        print("Created control key file:", path, "(contents not printed).")
        return
    if not args.role or not args.key_file:
        ap.error("--role and --key-file required")
    secret = args.key_file.read_text(encoding="utf-8").strip()
    if len(secret) < 32 or "\n" in secret:
        ap.error("invalid control key file")
    if args.role == "compute":
        if not args.data_dir or not args.archive_root:
            ap.error("compute needs --data-dir and --archive-root")
        config_file = args.data_dir / "meteor-runtime.json"
        config = json.loads(config_file.read_text(encoding="utf-8")) if config_file.is_file() else {}
        config.update(enabled=True, control_secret=secret, archive_root=str(args.archive_root.resolve()),
            python=args.python, rtl_sdr=args.rtl_sdr, satdump=args.satdump, dialect=args.dialect,
            device=args.device, gain_db=args.gain, ppm=args.ppm, sample_rate=1024000, minimum_free_gib=5)
        if args.hub_endpoint:
            if not args.hub_endpoint.startswith("tcp://"):
                ap.error("HUB endpoint must be tcp://INTERNAL_IP:PORT")
            config["hub_endpoint"] = args.hub_endpoint
        save(config_file, json.dumps(config, ensure_ascii=False, indent=2) + "\n")
        print("Receiver configured:", config_file.resolve())
    else:
        if not args.env_file:
            ap.error("web needs --env-file used by its existing service")
        file = args.env_file
        text = file.read_text(encoding="utf-8") if file.is_file() else ""
        lines = [line for line in text.splitlines() if not line.startswith(("ACS_METEOR_CONTROL_SECRET=", "ACS_METEOR_CONTROL_SECRET_FILE="))]
        key_path = str(args.key_file.resolve())
        if any(c in key_path for c in ['\r', '\n', '"']):
            ap.error("unsupported key path")
        lines.append('ACS_METEOR_CONTROL_SECRET_FILE="' + key_path + '"')
        save(file, "\n".join(lines) + "\n")
        print("Added secret-file reference to", file.resolve())
    print("Restart only the existing service for this component. No rules or reception started by configuration.")


if __name__ == "__main__":
    main()

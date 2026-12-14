#!/usr/bin/env python3
from __future__ import annotations
import hashlib
from acs_sdk.dataflow import DataflowConnection

last=None
with DataflowConnection.from_environment() as stream:
    for block in stream.blocks():
        print({
            "experiment_id":block.experiment_id,
            "stream_id":block.stream_id,
            "source_type":block.source_type,
            "sequence":block.sequence,
            "samples":block.sample_count,
            "sample_rate":block.sample_rate,
            "center_hz":block.center_hz,
            "format":block.payload_format,
            "bytes":len(block.payload),
            "sha256":hashlib.sha256(block.payload).hexdigest(),
        })
        stream.commit(block)
        last=block.sequence
        if last is not None and last >= 9:
            break

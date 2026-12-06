"""The three state files: control.json (commands), status.json (what the bot sees), events.jsonl (what happened)."""
import json
import os
import time


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, obj):
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def append_line(path, obj):
    with open(path, "a") as f:
        f.write(json.dumps(obj) + "\n")


def add_event(state_dir, kind, **fields):
    append_line(os.path.join(state_dir, "events.jsonl"), {"t": round(time.time(), 3), "kind": kind, **fields})


def tail(path, n):
    """The last n lines of a JSON-lines file, without reading all of it."""
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - n * 400))
            lines = f.read().splitlines()[-n:]
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            out.append(json.loads(line))
        except ValueError:
            pass  # the first line may be cut, the last may be half written
    return out

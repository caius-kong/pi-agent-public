#!/usr/bin/env python3
"""custom provider /models 每日 response diff。

输出（stdout，一行一条，`|` 分隔）：
  ERROR|<原因>                     取数失败，基线不动
  INIT|<N>                         首次运行，已建立基线
  NOCHANGE|<N>                     与基线一致
  CHANGED|<新增>|<删除>|<更新>|<总数>
  ADD|<id>|<类型>|<输入上限>|<输出上限>
  DEL|<id>
  UPD|<id>|<字段> <旧> → <新>;<字段> <旧> → <新>
"""

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

JOBS_DIR = Path(__file__).resolve().parent
AGENT_DIR = JOBS_DIR.parent
MODELS_JSON = AGENT_DIR / "models.json"
AUTH_JSON = AGENT_DIR / "auth.json"
STATE_FILE = JOBS_DIR / "state" / "custom-models.json"

FIELDS = [
    ("mode", "类型"),
    ("max_input_tokens", "输入上限"),
    ("max_output_tokens", "输出上限"),
    ("owned_by", "归属"),
    ("created", "创建时间"),
]
MAX_LINES = 40


def fail(reason):
    print(f"ERROR|{reason}")
    sys.exit(0)


def config():
    try:
        base = json.loads(MODELS_JSON.read_text())["providers"]["custom"]["baseUrl"]
    except Exception as exc:
        fail(f"models.json 里读不到 custom baseUrl: {exc}")
    key = os.environ.get("CUSTOM_API_KEY")
    if not key:
        try:
            key = json.loads(AUTH_JSON.read_text())["custom"]["key"]
        except Exception:
            key = None
    key = key or os.environ.get("OPENAI_API_KEY")
    if not key:
        fail("找不到 custom API key（auth.json / CUSTOM_API_KEY / OPENAI_API_KEY）")
    return base.rstrip("/"), key


def fetch(base, key):
    request = urllib.request.Request(
        f"{base}/models",
        headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            payload = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        fail(f"HTTP {exc.code}")
    except Exception as exc:
        fail(f"请求失败: {exc}")
    data = payload.get("data")
    if not isinstance(data, list) or not data:
        fail("响应 data[] 缺失或为空")
    return data


def normalize(data):
    models = {}
    for item in data:
        model_id = item.get("id")
        if not model_id:
            continue
        models[model_id] = {field: item.get(field) for field, _ in FIELDS}
    return models


def load_baseline():
    if not STATE_FILE.exists():
        return None
    try:
        return json.loads(STATE_FILE.read_text())["models"]
    except Exception:
        STATE_FILE.rename(STATE_FILE.with_suffix(".corrupt.json"))
        return None


def save_baseline(models):
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"models": models}, ensure_ascii=False, sort_keys=True, indent=0))
    tmp.replace(STATE_FILE)


def show(value):
    return "-" if value is None else str(value)


def main():
    base, key = config()
    current = normalize(fetch(base, key))
    baseline = load_baseline()

    if baseline is None:
        print(f"INIT|{len(current)}")
        save_baseline(current)
        return

    added = [model_id for model_id in current if model_id not in baseline]
    removed = [model_id for model_id in baseline if model_id not in current]
    updated = []
    for model_id in current:
        if model_id not in baseline:
            continue
        changes = []
        for field, label in FIELDS:
            before, after = baseline[model_id].get(field), current[model_id][field]
            if before != after:
                changes.append(f"{label} {show(before)} → {show(after)}")
        if changes:
            updated.append((model_id, changes))

    if not (added or removed or updated):
        print(f"NOCHANGE|{len(current)}")
        save_baseline(current)
        return

    lines = [f"CHANGED|{len(added)}|{len(removed)}|{len(updated)}|{len(current)}"]
    for model_id in sorted(added)[:MAX_LINES]:
        info = current[model_id]
        lines.append(
            f"ADD|{model_id}|{show(info['mode'])}|"
            f"{show(info['max_input_tokens'])}|{show(info['max_output_tokens'])}"
        )
    if len(added) > MAX_LINES:
        lines.append(f"MORE|新增|{len(added) - MAX_LINES}")
    for model_id in sorted(removed)[:MAX_LINES]:
        lines.append(f"DEL|{model_id}")
    if len(removed) > MAX_LINES:
        lines.append(f"MORE|删除|{len(removed) - MAX_LINES}")
    for model_id, changes in sorted(updated)[:MAX_LINES]:
        lines.append(f"UPD|{model_id}|{';'.join(changes)}")
    if len(updated) > MAX_LINES:
        lines.append(f"MORE|更新|{len(updated) - MAX_LINES}")

    print("\n".join(lines))
    save_baseline(current)


if __name__ == "__main__":
    main()

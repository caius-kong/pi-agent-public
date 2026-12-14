#!/usr/bin/env python3
"""生成 /tmp/morning-brief/index.html：只列出该目录里有哪些天的晨报。

不解析晨报内容——prompt 会变，结构随时可能不同。索引页用 iframe 直接套壳，
晨报 HTML 长什么样就显示什么样。
"""
import glob
import json
import os

JOBS = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = "/tmp/morning-brief"          # 晨报产物：重启/系统清理后自然消失，不堆积
TEMPLATE = os.path.join(JOBS, "index-template.html")
OUTPUT = os.path.join(JOBS, "index.html")   # 索引页要活过重启，留在仓库目录
DAY_GLOB = os.path.join(DATA_DIR, "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].html")


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    paths = sorted(glob.glob(DAY_GLOB), reverse=True)
    if not paths:
        raise SystemExit(f"{DATA_DIR} 里还没有任何 YYYY-MM-DD.html")
    dates = [os.path.basename(p)[:-5] for p in paths]
    tpl = open(TEMPLATE, encoding="utf-8").read()
    if "/*DATA*/" not in tpl:
        raise SystemExit("index-template.html 缺少 /*DATA*/ 占位")
    data = ("window.DAYS = " + json.dumps(dates) + ";\n"
            "window.DATA_DIR = " + json.dumps("file://" + DATA_DIR + "/") + ";")
    open(OUTPUT, "w", encoding="utf-8").write(tpl.replace("/*DATA*/", data))
    print(f"晨报索引已生成：{OUTPUT}（{len(dates)} 天，{dates[0]} 起）")


if __name__ == "__main__":
    main()

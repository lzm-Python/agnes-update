#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Agnes 网页版本地代理
====================
浏览器直接调各家 AI 接口会被跨域（CORS）拦，这个脚本在本机起一个转发端口，
网页版把请求交给它，它再原样转发出去，并把结果带跨域头返回。

用法：
    python proxy.py            # 默认 8787 端口
    python proxy.py 9000       # 指定端口

然后把网页版「设置」里的代理地址填成   http://127.0.0.1:8787/

只用标准库，不用装任何东西。Ctrl+C 退出。
"""

import json
import sys
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
TIMEOUT = 300

OK_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Max-Age": "86400",
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # 只打一行，别刷屏
        sys.stderr.write("[proxy] %s\n" % (fmt % args))

    def _cors(self, code=200, ctype="application/json; charset=utf-8", body=b"{}"):
        self.send_response(code)
        for k, v in OK_HEADERS.items():
            self.send_header(k, v)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._cors(204, body=b"")

    def do_GET(self):
        self._cors(200, body=json.dumps({
            "ok": True,
            "name": "Agnes Web Proxy",
            "port": PORT,
            "usage": "POST {'url','method','headers','body'}",
        }).encode("utf-8"))

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            req = json.loads(raw.decode("utf-8"))
        except Exception as e:
            self._cors(400, body=json.dumps({"error": {"message": "bad request: %s" % e}}).encode("utf-8"))
            return

        url = (req.get("url") or "").strip()
        if not url.startswith("http"):
            self._cors(400, body=json.dumps({"error": {"message": "missing url"}}).encode("utf-8"))
            return

        method = (req.get("method") or "POST").upper()
        headers = req.get("headers") or {}
        body = req.get("body")
        if isinstance(body, str):
            body = body.encode("utf-8")
        elif body is None:
            body = None
        elif not isinstance(body, (bytes, bytearray)):
            body = json.dumps(body).encode("utf-8")

        out = urllib.request.Request(url, data=body, method=method)
        for k, v in headers.items():
            if k.lower() in ("host", "content-length", "origin", "referer"):
                continue
            out.add_header(k, v)
        if not any(k.lower() == "user-agent" for k in headers):
            out.add_header("User-Agent", "AgnesWebProxy/1.0")

        try:
            with urllib.request.urlopen(out, timeout=TIMEOUT) as r:
                data = r.read()
                ctype = r.headers.get("Content-Type", "application/json; charset=utf-8")
                self._cors(200, ctype=ctype, body=data)
        except urllib.error.HTTPError as e:
            data = e.read()
            ctype = e.headers.get("Content-Type", "application/json; charset=utf-8")
            self._cors(e.code, ctype=ctype, body=data)
        except Exception as e:
            self._cors(502, body=json.dumps(
                {"error": {"message": "upstream failed: %s" % e}}).encode("utf-8"))


def main():
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("Agnes 网页版代理已启动：http://127.0.0.1:%d/" % PORT)
    print("把这个地址填进网页版「设置 → 本地代理地址」里。Ctrl+C 退出。")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")


if __name__ == "__main__":
    main()
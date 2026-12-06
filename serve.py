#!/usr/bin/env python3
"""Static dev server that tells the browser never to cache (ES modules are otherwise cached and can mix old and new files).
Usage: python3 serve.py [port]   (default 8000)"""
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

class NoCache(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, max-age=0')
        super().end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
print(f'Serving on http://localhost:{port}/ (no caching)')
ThreadingHTTPServer(('', port), NoCache).serve_forever()

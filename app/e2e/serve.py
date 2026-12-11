# Serves the demo build (app/dist) on :4177 with the same kind of content
# security policy the hosted demo runs under: only the page's own files, data:
# and blob: images, Google Fonts, nothing else. Build first: npm run build:artifact
import functools, http.server, os, sys
DIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'dist')
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 4177
CSP = ("default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; "
       "connect-src 'self' data: blob:; worker-src 'self' blob:; font-src 'self' data: https://fonts.gstatic.com")

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.wasm': 'application/wasm'}
    def end_headers(self):
        self.send_header('Content-Security-Policy', CSP); super().end_headers()
    def log_message(self, *a): pass

print(f'demo on http://localhost:{PORT}/index.html')
http.server.ThreadingHTTPServer(('', PORT), functools.partial(Handler, directory=DIST)).serve_forever()

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const HOST = '127.0.0.1';
// A fixed port is intentional: localStorage and service workers are origin-scoped.
const PORT = 17863;
const ROOT_FILES = new Set([
  'index.html', 'offline.html', 'sw.js', 'manifest.json', 'manifest.webmanifest',
  'app-version.json', 'update-manifest.json', 'icon.svg',
]);
const DIRECTORIES = new Set(['assets', 'css', 'js', 'audio', 'sound', 'sounds', 'icons']);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};

function resolveStaticFile(root, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const parts = decoded.split('/').filter(Boolean);
  if (parts.some((part) => part.startsWith('.') || part.includes(':'))) return null;
  if (parts.length === 0) return path.join(root, 'index.html');
  if (parts.length === 1 && ROOT_FILES.has(parts[0])) return path.join(root, parts[0]);
  if (parts.length === 1 && /^icon[-.].+/i.test(parts[0])) return path.join(root, parts[0]);
  if (parts.length === 1 && /\.(?:mp3|m4a|wav|ogg|opus|aac|flac)$/i.test(parts[0])) return path.join(root, parts[0]);
  if (parts.length > 1 && DIRECTORIES.has(parts[0])) return path.join(root, ...parts);
  return null;
}

function createAppServer({ rootDir, host = HOST, port = PORT } = {}) {
  if (!rootDir) throw new Error('The static app directory is required');
  const root = path.resolve(rootDir);
  const server = http.createServer((request, response) => {
    const send = (status, text) => {
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      response.end(request.method === 'HEAD' ? undefined : text);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      return send(405, 'Method not allowed');
    }

    const expectedHost = `${host}:${server.address()?.port || port}`;
    if (request.headers.host !== expectedHost) return send(403, 'Forbidden host');

    let pathname;
    try { pathname = new URL(request.url, `http://${expectedHost}`).pathname; } catch { return send(400, 'Bad request'); }
    const file = resolveStaticFile(root, pathname);
    if (!file) return send(404, 'Not found');

    fs.stat(file, (statError, stats) => {
      if (statError || !stats.isFile()) return send(404, 'Not found');
      const extension = path.extname(file).toLowerCase();
      const headers = {
        'Content-Type': MIME[extension] || 'application/octet-stream',
        'Content-Length': stats.size,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (path.basename(file) === 'sw.js') headers['Service-Worker-Allowed'] = '/';
      if (request.method === 'HEAD') {
        response.writeHead(200, headers);
        return response.end();
      }
      const stream = fs.createReadStream(file);
      stream.on('error', () => { if (!response.headersSent) send(500, 'Could not read resource'); else response.destroy(); });
      response.writeHead(200, headers);
      stream.pipe(response);
    });
  });

  const listen = () => new Promise((resolve, reject) => {
    const onError = (error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => {
      server.off('error', onError);
      resolve(`http://${host}:${server.address().port}/`);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
  const close = () => new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
  return { server, listen, close };
}

function isLocalUrl(value, origin) {
  if (!origin || typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    const expected = new URL(origin).origin;
    return (url.protocol === 'http:' && url.origin === expected) || (url.protocol === 'blob:' && url.origin === expected);
  } catch { return false; }
}

module.exports = { HOST, PORT, createAppServer, isLocalUrl, resolveStaticFile };

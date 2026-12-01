import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleAuthRequest } from './api/auth/[...auth].js';
import { handleServeRequest } from './api/serve.js';
import { sendWebResponse, toWebRequest } from './lib/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvFiles() {
  for (const name of ['.env', '.env.local']) {
    const envPath = path.join(__dirname, name);
    if (!fs.existsSync(envPath)) continue;
    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
    }
  }
}

loadEnvFiles();

const PORT = Number(process.env.PORT || 4173);

const server = http.createServer(async (nodeReq, nodeRes) => {
  try {
    const webReq = await toWebRequest(nodeReq);
    const pathname = new URL(webReq.url).pathname;

    if (pathname === '/robots.txt') {
      const robotsPath = path.join(__dirname, 'public', 'robots.txt');
      const content = fs.existsSync(robotsPath) ? fs.readFileSync(robotsPath, 'utf8') : '';
      nodeRes.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      nodeRes.end(content);
      return;
    }

    const webRes = pathname.startsWith('/api/auth')
      ? await handleAuthRequest(webReq)
      : await handleServeRequest(webReq);

    await sendWebResponse(nodeRes, webRes);
  } catch (err) {
    console.error('Server error:', err);
    nodeRes.statusCode = 500;
    nodeRes.setHeader('Content-Type', 'text/plain; charset=utf-8');
    nodeRes.end('Internal Server Error');
  }
});

server.listen(PORT, () => {
  console.log(`Protected ASCII Portrait server running at http://localhost:${PORT}`);
});


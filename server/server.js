/**
 * Static file server + the assistant endpoint.
 *
 * Node built-ins only. The Anthropic SDK is imported lazily by server/claude.js
 * so the editor still boots (with the offline planner) before `npm install`.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as claude from './claude.js';
import { heuristicExtend, heuristicGenerate, heuristicReview } from './heuristic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIRS = ['src', 'public'];
const MAX_BODY = 1_000_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

/** Tiny .env reader — avoids a dependency for one file of KEY=value lines. */
async function loadEnv() {
  try {
    const text = await fs.readFile(path.join(ROOT, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key]) continue; // real environment wins
      process.env[key] = rawValue.replace(/^['"]|['"]$/g, '');
    }
  } catch {
    /* no .env file — fine */
  }
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (error) {
        reject(new Error(`Invalid JSON body: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(ROOT, relative);

  // Only the app shell and the two asset directories are reachable.
  const top = path.relative(ROOT, resolved).split(path.sep)[0];
  const allowed = resolved === path.join(ROOT, 'index.html') || PUBLIC_DIRS.includes(top);
  if (!allowed || !resolved.startsWith(ROOT)) {
    res.writeHead(404).end('Not found');
    return;
  }

  try {
    const data = await fs.readFile(resolved);
    res.writeHead(200, {
      'content-type': MIME[path.extname(resolved)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

async function handleAssist(body) {
  const mode = ['generate', 'extend', 'review'].includes(body.mode) ? body.mode : 'generate';
  const prompt = String(body.prompt || '').slice(0, 12_000);
  const graph = body.graph && typeof body.graph === 'object' ? body.graph : { nodes: [], edges: [] };

  if (!prompt.trim() && mode !== 'review') {
    return { status: 400, payload: { ok: false, error: 'Describe what you want first.' } };
  }
  if (mode !== 'generate' && !graph.nodes?.length) {
    return { status: 400, payload: { ok: false, error: 'There is no workflow on the canvas yet — use Draft first.' } };
  }

  if (!claude.isConfigured()) {
    return { status: 200, payload: { ok: true, source: 'heuristic', ...runHeuristic(mode, prompt, graph) } };
  }

  try {
    const result = mode === 'generate'
      ? await claude.generate(prompt)
      : mode === 'extend'
        ? await claude.extend(prompt, graph)
        : await claude.review(prompt, graph);

    if (mode === 'review') {
      return {
        status: 200,
        payload: { ok: true, source: 'claude', message: result.summary, findings: result.findings },
      };
    }
    return {
      status: 200,
      payload: {
        ok: true,
        source: 'claude',
        message: result.summary,
        graph: { name: result.name, nodes: result.nodes, edges: result.edges },
      },
    };
  } catch (error) {
    const missingSdk = error.code === 'ERR_MODULE_NOT_FOUND';
    console.error('[assist]', error.message);
    return {
      status: missingSdk ? 200 : 502,
      payload: missingSdk
        ? {
          ok: true,
          source: 'heuristic',
          ...runHeuristic(mode, prompt, graph),
          message: `${runHeuristic(mode, prompt, graph).message} (Run "npm install" to enable the Claude assistant.)`,
        }
        : { ok: false, error: error.message },
    };
  }
}

function runHeuristic(mode, prompt, graph) {
  if (mode === 'review') {
    const result = heuristicReview(graph);
    return { message: result.summary, findings: result.findings };
  }
  const result = mode === 'generate' ? heuristicGenerate(prompt) : heuristicExtend(prompt, graph);
  return {
    message: result.summary,
    graph: { name: result.name, nodes: result.nodes, edges: result.edges },
  };
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/api/status' && req.method === 'GET') {
      json(res, 200, {
        available: claude.isConfigured(),
        model: claude.modelName(),
        fallback: 'heuristic',
      });
      return;
    }

    if (url.pathname === '/api/assist' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const { status, payload } = await handleAssist(body);
        json(res, status, payload);
      } catch (error) {
        json(res, 400, { ok: false, error: error.message });
      }
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      await serveStatic(req, res, url.pathname);
      return;
    }

    res.writeHead(405).end('Method not allowed');
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await loadEnv();
  const port = Number(process.env.PORT) || 4173;
  createServer().listen(port, () => {
    const mode = claude.isConfigured()
      ? `Claude assistant enabled (${claude.modelName()})`
      : 'No ANTHROPIC_API_KEY — assistant will use the offline planner';
    console.log(`FlowForge  →  http://localhost:${port}\n${mode}`);
  });
}

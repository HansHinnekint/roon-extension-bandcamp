import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { AudioRelay } from '../roon/relay.js';
import type { WebApi } from './api.js';
import type { Logger } from '../core/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Single combined HTTP server: the companion browsing/control web page and
 * JSON API on `/`, and the Roon-facing audio relay mounted at `/stream` —
 * one port for the whole extension (see docs/protocol-notes.md for why the
 * relay exists at all: Roon has no play-arbitrary-URL API).
 */
export class WebServer {
  private server: Server | undefined;

  constructor(
    private readonly opts: {
      port: number;
      relay: AudioRelay;
      api: WebApi;
      logger: Logger;
    },
  ) {}

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.server = createServer((req, res) => void this.route(req, res));
      this.server.listen(this.opts.port, '0.0.0.0', () => resolve());
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) return resolve();
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (path.startsWith('/stream')) {
      this.opts.relay.handleRequest(req, res);
      return;
    }

    if (path === '/' && req.method === 'GET') {
      const html = readFileSync(join(__dirname, 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (!path.startsWith('/api/')) {
      res.writeHead(404).end();
      return;
    }

    try {
      const result = await this.dispatchApi(path, req, url);
      res.writeHead(result.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result.body));
    } catch (err) {
      this.opts.logger.error({ err, path }, 'web: api handler failed');
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? JSON.parse(text) : {};
  }

  private async dispatchApi(path: string, req: IncomingMessage, url: URL) {
    const { api } = this.opts;
    if (path === '/api/zones' && req.method === 'GET') return api.zones();
    if (path === '/api/collection' && req.method === 'GET') return api.collection();
    if (path === '/api/wishlist' && req.method === 'GET') return api.wishlist();
    if (path === '/api/search' && req.method === 'GET') return api.search(url.searchParams.get('q') ?? undefined);
    if (path === '/api/discover' && req.method === 'GET') {
      return api.discover({
        tag: url.searchParams.get('tag') ?? undefined,
        customTag: url.searchParams.get('customTag') ?? undefined,
        categoryId: url.searchParams.get('categoryId') ?? undefined,
        locationId: url.searchParams.get('locationId') ?? undefined,
        sort: url.searchParams.get('sort') ?? undefined,
        cursor: url.searchParams.get('cursor') ?? undefined,
      });
    }
    if (path === '/api/discover-filters' && req.method === 'GET') return api.discoverFilters();
    if (path === '/api/recommendations' && req.method === 'GET') {
      return api.recommendations(url.searchParams.get('url') ?? undefined);
    }
    if (path === '/api/album' && req.method === 'GET') {
      return api.albumDetail(url.searchParams.get('url') ?? undefined);
    }
    if (path === '/api/now-playing' && req.method === 'GET') return Promise.resolve(api.nowPlaying());
    if (path === '/api/play' && req.method === 'POST') {
      const body = (await this.readJsonBody(req)) as { url?: string; zoneId?: string; startTrackNum?: number };
      return api.play(body);
    }
    if (path === '/api/control' && req.method === 'POST') {
      const body = (await this.readJsonBody(req)) as { action?: string };
      return api.control(body.action ?? '');
    }
    if (path === '/api/settings' && req.method === 'GET') return Promise.resolve(api.settings());
    if (path === '/api/settings' && req.method === 'POST') {
      const body = (await this.readJsonBody(req)) as Parameters<typeof api.updateSettings>[0];
      return api.updateSettings(body);
    }
    return { status: 404, body: { error: 'not found' } };
  }
}

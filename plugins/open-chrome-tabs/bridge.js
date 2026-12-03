const http = require('node:http');
const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { EventEmitter } = require('node:events');

const HOST = '127.0.0.1';
const PORT = 43721;
const EXTENSION_ORIGIN = 'chrome-extension://kgdnajhpcihlcaloghdoomalkmgpekcg';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HEX_KEY = /^[a-f0-9]{64}$/;
const POLL_TIMEOUT = 15_000;
const TASK_TIMEOUT = 2500;
const MAX_BODY = 8 * 1024 * 1024;

function createBridge(secret, port = PORT) {
  const key = Buffer.from(secret, 'hex');
  const peers = new Map();
  const pending = new Map();
  const events = new EventEmitter();

  function sign(direction, message) {
    return createHmac('sha256', key).update(`${direction}:${message}`).digest();
  }

  function finish(response, status, body) {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(body);
  }

  function dispatch(peer) {
    if (!peer.reply) return;
    const task = peer.queue.shift();
    if (task) peer.reply(task.command);
  }

  function receivePoll(request, response) {
    const { client, challenge } = request;
    if (!UUID.test(challenge)) return finish(response, 400);
    for (const [id, peer] of peers) {
      if (!peer.reply && !peer.queue.length && Date.now() - peer.seen > 30_000) peers.delete(id);
    }
    const isNew = !peers.has(client);
    const peer = peers.get(client) || { queue: [] };
    peers.set(client, peer);
    peer.seen = Date.now();
    peer.reply?.(null);

    const timer = setTimeout(() => peer.reply?.(null), POLL_TIMEOUT);
    function clear() {
      clearTimeout(timer);
      if (peer.reply === reply) peer.reply = null;
      peer.seen = Date.now();
    }
    function reply(command) {
      clear();
      const message = JSON.stringify({ challenge, command });
      finish(response, 200, JSON.stringify({ message, mac: sign('response', message).toString('hex') }));
    }
    peer.reply = reply;
    response.once('close', clear);
    dispatch(peer);
    if (isNew) events.emit('peer', client);
  }

  function receiveResult(request, response) {
    const task = pending.get(request.id);
    if (!task || task.client !== request.client) return finish(response, 409);
    task.complete(request);
    finish(response, 204);
  }

  function readRequest(request, response) {
    if (request.method !== 'POST' || request.url !== '/bridge' ||
        request.headers.host !== `${HOST}:${server.address().port}` ||
        request.headers.origin !== EXTENSION_ORIGIN) {
      request.resume();
      return finish(response, 403);
    }

    const parts = [];
    let bytes = 0;
    request.on('data', part => {
      bytes += part.length;
      if (bytes > MAX_BODY) request.destroy();
      else parts.push(part);
    });
    request.on('error', () => response.destroy());
    request.on('end', () => {
      let payload;
      try {
        const { message, mac } = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (typeof message !== 'string' || typeof mac !== 'string' || !HEX_KEY.test(mac) ||
            !timingSafeEqual(sign('request', message), Buffer.from(mac, 'hex'))) {
          return finish(response, 401);
        }
        payload = JSON.parse(message);
        if (typeof payload?.client !== 'string' || !UUID.test(payload.client)) return finish(response, 400);
      } catch {
        return finish(response, 400);
      }
      if (payload.kind === 'next') return receivePoll(payload, response);
      if (payload.kind === 'result') return receiveResult(payload, response);
      finish(response, 400);
    });
  }

  const server = http.createServer({ requestTimeout: 25_000, headersTimeout: 4000 }, readRequest);
  server.maxConnections = 48;
  server.setTimeout(22_000, socket => socket.destroy());
  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => resolve(server.address()));
  });

  function send(client, command) {
    const peer = peers.get(client);
    if (!peer || Date.now() - peer.seen > 20_000) return Promise.resolve(null);
    command = { id: randomUUID(), ...command };
    return new Promise(resolve => {
      const timer = setTimeout(() => task.complete(null), TASK_TIMEOUT);
      const task = {
        client, command,
        complete(result) {
          clearTimeout(timer);
          pending.delete(command.id);
          const index = peer.queue.indexOf(task);
          if (index !== -1) peer.queue.splice(index, 1);
          resolve(result);
        },
      };
      peer.queue.push(task);
      pending.set(command.id, task);
      dispatch(peer);
    });
  }

  return {
    ready, events,
    async listTabs() {
      const clients = [...peers.keys()].filter(id => Date.now() - peers.get(id).seen < 20_000);
      const reports = await Promise.all(clients.map(id => send(id, { action: 'list' })));
      const live = reports.filter(report => report?.ok && Array.isArray(report.tabs));
      const tabs = live.flatMap(({ tabs, client }) => tabs.filter(tab =>
        Number.isInteger(tab?.id) && Number.isInteger(tab.windowId) &&
        typeof tab.title === 'string' && typeof tab.url === 'string'
      ).map(tab => ({ ...tab, client })));
      return { connected: live.length > 0, tabs, incomplete: live.length > 0 && live.length !== clients.length };
    },
    async activate(client, tabId, url) {
      const result = await send(client, { action: 'activate', tabId, url });
      return { ok: result?.ok === true, reason: result?.reason || 'offline' };
    },
    close() {
      for (const task of pending.values()) task.complete(null);
      server.close();
      server.closeAllConnections();
    },
  };
}

module.exports = { createBridge, HEX_KEY };

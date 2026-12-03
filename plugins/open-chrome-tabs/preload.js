const { randomBytes } = require('node:crypto');
const { createBridge, HEX_KEY } = require('./bridge.js');

const STORAGE_KEY = 'chrome-tab-connector-secret';
let bridge;

async function service() {
  if (!bridge) {
    let secret = window.ztools.dbStorage.getItem(STORAGE_KEY);
    if (!HEX_KEY.test(secret)) {
      secret = randomBytes(32).toString('hex');
      window.ztools.dbStorage.setItem(STORAGE_KEY, secret);
    }
    const current = createBridge(secret);
    bridge = current;
    try {
      await current.ready;
    } catch (error) {
      if (bridge === current) bridge = null;
      throw error;
    }
  }
  await bridge.ready;
  return bridge;
}

window.chromeTabConnector = {
  async list() {
    try {
      return await (await service()).listTabs();
    } catch (error) {
      return { connected: false, tabs: [], error: error.code === 'EADDRINUSE' ? 'port' : 'bridge' };
    }
  },
  async activate(client, id, url) {
    return (await service()).activate(client, id, url);
  },
  copyPairingCode() {
    const secret = window.ztools.dbStorage.getItem(STORAGE_KEY);
    return HEX_KEY.test(secret) && window.ztools.copyText(secret);
  },
};

window.addEventListener('unload', () => bridge?.close(), { once: true });

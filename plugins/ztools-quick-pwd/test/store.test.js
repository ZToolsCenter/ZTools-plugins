const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../libs/store');

// 创建独立临时测试目录
function createTempUserData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-quick-pwd-test-'));
}

test('保存密码库后应生成主文件，并在再次保存时维护有效的 .bak 备份', () => {
  const userData = createTempUserData();
  try {
    store.init(userData);
    const vaultDir = path.join(userData, 'ztools-quick-pwd');
    const vaultPath = path.join(vaultDir, 'vault.json');
    const bakPath = path.join(vaultDir, 'vault.json.bak');

    const v1 = store.getDefaultVault();
    v1.salt = 'salt-v1';
    v1.verifyToken = { iv: '11', tag: '22', data: '33' };
    v1.entries = [{ id: 'e1', label: 'GitHub', username: 'alice', encryptedPwd: { iv: 'a', tag: 'b', data: 'c' } }];
    store.save(v1);

    assert.equal(fs.existsSync(vaultPath), true);

    const v2 = store.load();
    v2.entries.push({ id: 'e2', label: 'GitLab', username: 'bob', encryptedPwd: { iv: 'd', tag: 'e', data: 'f' } });
    store.save(v2);

    assert.equal(fs.existsSync(bakPath), true, '二次保存时应生成 vault.json.bak 备份');
    const bakData = JSON.parse(fs.readFileSync(bakPath, 'utf8'));
    assert.equal(bakData.entries.length, 1);
    assert.equal(bakData.entries[0].id, 'e1');

    const loaded = store.load();
    assert.equal(loaded.entries.length, 2);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('当 vault.json 因关机断电损坏为全 NUL 字节时，应自动从 vault.json.bak 恢复并隔离损坏文件', () => {
  const userData = createTempUserData();
  try {
    store.init(userData);
    const vaultDir = path.join(userData, 'ztools-quick-pwd');
    const vaultPath = path.join(vaultDir, 'vault.json');

    // 先保存两次，确保主文件和 .bak 都存在
    const v1 = store.getDefaultVault();
    v1.salt = 'salt-valid';
    v1.verifyToken = { iv: '11', tag: '22', data: '33' };
    v1.entries = [{ id: 'e1', label: '重要账号', username: 'admin', encryptedPwd: { iv: 'a', tag: 'b', data: 'c' } }];
    store.save(v1);

    v1.entries[0].useCount = 1;
    store.save(v1);

    // 模拟 Windows 异常关机导致的 NTFS NUL 字节损坏
    fs.writeFileSync(vaultPath, Buffer.alloc(670, 0));

    const recovered = store.load();
    assert.equal(recovered.salt, 'salt-valid', '应从备份恢复 salt，而不是降级为空库');
    assert.equal(recovered.entries.length, 1, '应从备份恢复全部密码条目');
    assert.equal(recovered.entries[0].label, '重要账号');

    // 验证主文件已被自动修复
    const repairedRaw = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    assert.equal(repairedRaw.entries.length, 1);

    // 验证损坏文件已被隔离留存
    const files = fs.readdirSync(vaultDir);
    assert.equal(files.some((f) => f.startsWith('vault.corrupt.')), true, '损坏文件应被隔离为 vault.corrupt.*.json');
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('当 vault.json 丢失但 vault.json.bak 存在时，应自动从备份恢复', () => {
  const userData = createTempUserData();
  try {
    store.init(userData);
    const vaultDir = path.join(userData, 'ztools-quick-pwd');
    const vaultPath = path.join(vaultDir, 'vault.json');

    const v1 = store.getDefaultVault();
    v1.salt = 'salt-bak-only';
    v1.verifyToken = { iv: '11', tag: '22', data: '33' };
    v1.entries = [{ id: 'e1', label: '生产环境', username: 'root', encryptedPwd: { iv: 'a', tag: 'b', data: 'c' } }];
    store.save(v1);
    store.save(v1);

    // 模拟主文件丢失
    fs.unlinkSync(vaultPath);

    const recovered = store.load();
    assert.equal(recovered.salt, 'salt-bak-only');
    assert.equal(recovered.entries.length, 1);
    assert.equal(fs.existsSync(vaultPath), true, '应自动重建 vault.json');
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('当 vault.json 损坏且无任何备份时，应隔离损坏文件并记录健康状态而非静默抹除', () => {
  const userData = createTempUserData();
  try {
    store.init(userData);
    const vaultDir = path.join(userData, 'ztools-quick-pwd');
    const vaultPath = path.join(vaultDir, 'vault.json');

    fs.writeFileSync(vaultPath, '{"broken": true', 'utf8');

    const loaded = store.load();
    assert.equal(loaded.entries.length, 0);

    const files = fs.readdirSync(vaultDir);
    assert.equal(files.some((f) => f.startsWith('vault.corrupt.')), true, '无备份时也必须隔离保留损坏文件');

    const health = store.getLoadHealth();
    assert.equal(health.status, 'corrupted_isolated');
    assert.ok(health.corruptBackupPath);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

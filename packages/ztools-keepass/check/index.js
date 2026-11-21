// ===== ZTools KeePass Plugin =====

// Register Argon2 implementation for kdbxweb (required for KDBX4 databases)
if (window.kdbxweb && window.kdbxweb.CryptoEngine && window.Module) {
  window.kdbxweb.CryptoEngine.setArgon2Impl(async function(
    password, salt, memory, iterations, length, parallelism, type, version
  ) {
    // password and salt are Uint8Array
    const passwordPtr = Module._malloc(password.length);
    const saltPtr = Module._malloc(salt.length);
    const outPtr = Module._malloc(length);
    
    Module.HEAPU8.set(password, passwordPtr);
    Module.HEAPU8.set(salt, saltPtr);
    
    // argon2_hash parameters:
    // iterations, memory (KB), parallelism, hash length, type (Argon2id=2, Argon2d=0), version, pwd, pwdlen, salt, saltlen, hash, hashlen, out, outlen
    const typeArg = type === 2 ? 2 : 0; // Argon2id = 2, Argon2d = 0
    const versionArg = version || 0x13; // 0x13 = 19 (version 1.3)
    
    const result = Module._argon2_hash(
      iterations,
      memory,
      parallelism,
      passwordPtr,
      password.length,
      saltPtr,
      salt.length,
      outPtr,
      length,
      typeArg,
      versionArg
    );
    
    if (result !== 0) {
      const errorPtr = Module._argon2_error_message(result);
      const errorMsg = Module.UTF8ToString(errorPtr);
      Module._free(passwordPtr);
      Module._free(saltPtr);
      Module._free(outPtr);
      throw new Error('Argon2 error: ' + errorMsg);
    }
    
    const hash = new Uint8Array(length);
    hash.set(Module.HEAPU8.subarray(outPtr, outPtr + length));
    
    Module._free(passwordPtr);
    Module._free(saltPtr);
    Module._free(outPtr);
    
    return hash.buffer;
  });
}

let currentKdbx = null;
let currentFilePath = null;
let currentSource = null; // { type: 'local'|'webdav', url, username, password }

// UI elements
let container;
let openBtn;
let newBtn;
let saveBtn;
let webdavBtn;
let entriesList;
let fileInput;

// Initialize UI
function initUI() {
  container = document.getElementById('app') || document.body;
  container.innerHTML = `
    <div style="padding: 20px; font-family: sans-serif;">
      <h1>KeePass 密码管理</h1>
      <div style="margin-bottom: 20px;">
        <button id="openBtn">打开密码库</button>
        <button id="webdavBtn">WebDAV 远程库</button>
        <button id="newBtn">新建密码库</button>
        <button id="saveBtn" style="margin-left: 10px;" disabled>保存密码库</button>
        <input type="file" id="fileInput" style="display: none;" accept=".kdbx">
      </div>
      <div id="entriesList" style="border: 1px solid #ccc; max-height: 400px; overflow-y: auto;">
        <p>请打开或创建一个密码库</p>
      </div>
    </div>
  `;

  // Get UI elements
  openBtn = document.getElementById('openBtn');
  newBtn = document.getElementById('newBtn');
  saveBtn = document.getElementById('saveBtn');
  entriesList = document.getElementById('entriesList');
  fileInput = document.getElementById('fileInput');

  // Event listeners
  openBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', handleFileSelect);
  webdavBtn.addEventListener('click', showWebdavDialog);
  newBtn.addEventListener('click', createNewKdbx);
  saveBtn.addEventListener('click', saveKdbx);
}

// Handle file selection with password prompt
async function handleFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;

  // Prompt for password (empty allowed)
  const password = await promptPassword('请输入密码库密码（可留空）:');
  if (password === null) { // user cancelled
    return;
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    // Create credentials from password string
    const passwordValue = password ? window.kdbxweb.ProtectedValue.fromString(password) : null;
    const credentials = new window.kdbxweb.KdbxCredentials(passwordValue);
    currentKdbx = await window.kdbxweb.Kdbx.load(arrayBuffer, credentials);
    currentFilePath = file.name;
    updateUI();
    showMessage(`已加载: ${file.name}`);
  } catch (err) {
    showError(`加载失败: ${err.message}\n请确认密码是否正确。`);
  }
}

// Prompt for password using a simple dialog
function promptPassword(message) {
  return new Promise((resolve) => {
    const dialog = document.createElement('div');
    dialog.style.position = 'fixed';
    dialog.style.top = '0';
    dialog.style.left = '0';
    dialog.style.width = '100%';
    dialog.style.height = '100%';
    dialog.style.background = 'rgba(0,0,0,0.5)';
    dialog.style.display = 'flex';
    dialog.style.alignItems = 'center';
    dialog.style.justifyContent = 'center';
    dialog.style.zIndex = '1000';

    const form = document.createElement('div');
    form.style.background = '#fff';
    form.style.padding = '20px';
    form.style.borderRadius = '8px';
    form.style.width = '300px';
    form.style.boxShadow = '0 4px 12px rgba(0,0,0,0.15)';

    const label = document.createElement('label');
    label.textContent = message;
    label.style.display = 'block';
    label.style.marginBottom = '10px';

    const input = document.createElement('input');
    input.type = 'password';
    input.placeholder = '密码';
    input.style.width = '100%';
    input.style.padding = '8px';
    input.style.marginBottom = '15px';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        submit();
      }
    });

    const buttons = document.createElement('div');
    buttons.style.display = 'flex';
    buttons.style.justifyContent = 'space-between';

    const okBtn = document.createElement('button');
    okBtn.textContent = '确定';
    okBtn.style.padding = '8px 16px';
    okBtn.addEventListener('click', submit);

    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = '取消';
    cancelBtn.style.padding = '8px 16px';
    cancelBtn.addEventListener('click', () => {
      document.body.removeChild(dialog);
      resolve(null);
    });

    buttons.appendChild(okBtn);
    buttons.appendChild(cancelBtn);
    form.appendChild(label);
    form.appendChild(input);
    form.appendChild(buttons);
    dialog.appendChild(form);
    document.body.appendChild(dialog);
    input.focus();

    function submit() {
      const value = input.value;
      document.body.removeChild(dialog);
      resolve(value);
    }
  });
}

// WebDAV client — supports Nextcloud / OwnCloud / 坚果云 / 其他 WebDAV 服务器
const WebDAV = {
  async fetch(url, username, password, method = 'GET', body = null) {
    const headers = {};
    if (username) {
      headers['Authorization'] = 'Basic ' + btoa(unescape(encodeURIComponent(username)) + ':' + unescape(encodeURIComponent(password)));
    }
    const options = { method, headers };
    if (body) {
      options.body = body;
      options.headers['Content-Type'] = 'application/octet-stream';
      options.headers['Content-Length'] = body.byteLength;
    }
    const resp = await fetch(url, options);
    if (!resp.ok) {
      throw new Error(`WebDAV 请求失败: ${resp.status} ${resp.statusText}`);
    }
    return resp;
  },

  async load(url, username, password) {
    const resp = await this.fetch(url, username, password, 'GET');
    return await resp.arrayBuffer();
  },

  async save(url, username, password, data) {
    await this.fetch(url, username, password, 'PUT', data);
  }
};

// Show WebDAV connection dialog
function showWebdavDialog() {
  const url = prompt('请输入 WebDAV 数据库 URL:\n例如: https://mycloud.example.com/remote.php/dav/files/user/keepass.kdbx');
  if (!url) return;

  const username = prompt('请输入用户名（可留空）:', '');
  if (username === null) return;

  const password = await promptPassword('请输入 WebDAV 密码:');
  if (password === null) return;

  openWebdavDatabase(url, username, password);
}

// Open a WebDAV-hosted .kdbx file
async function openWebdavDatabase(url, username, password) {
  try {
    // Show loading message
    const saveBtn = document.getElementById('saveBtn');
    saveBtn.disabled = true;
    const entriesList = document.getElementById('entriesList');
    entriesList.innerHTML = '<p>正在从 WebDAV 加载...</p>';

    const data = await WebDAV.load(url, username, password);

    // Prompt for database password
    const dbPassword = await promptPassword('请输入密码库密码（可留空）:');
    if (dbPassword === null) {
      entriesList.innerHTML = '<p>已取消</p>';
      saveBtn.disabled = true;
      return;
    }

    const passwordValue = dbPassword ? window.kdbxweb.ProtectedValue.fromString(dbPassword) : null;
    const credentials = new window.kdbxweb.KdbxCredentials(passwordValue);
    currentKdbx = await window.kdbxweb.Kdbx.load(data, credentials);

    currentSource = { type: 'webdav', url, username, password };
    currentFilePath = url.split('/').pop() || 'keepass.kdbx';

    updateUI();
    showMessage(`已从 WebDAV 加载: ${currentFilePath}`);
  } catch (err) {
    showError(`WebDAV 加载失败: ${err.message}`);
    const entriesList = document.getElementById('entriesList');
    entriesList.innerHTML = '<p>加载失败</p>';
  }
}

// Create a new KDBX database
function createNewKdbx() {
  const passwordValue = null; // empty password
  const credentials = new window.kdbxweb.KdbxCredentials(passwordValue);
  currentKdbx = window.kdbxweb.Kdbx.create(credentials, '新密码库');
  currentFilePath = null;
  currentSource = null;
  updateUI();
  showMessage('已创建新密码库');
}

// Save the KDBX database
async function saveKdbx() {
  if (!currentKdbx) return;

  try {
    const kdbxData = await currentKdbx.save();

    if (currentSource && currentSource.type === 'webdav') {
      // Save to WebDAV
      await WebDAV.save(currentSource.url, currentSource.username, currentSource.password, kdbxData);
      showMessage('已保存到 WebDAV');
    } else {
      // Save locally (download)
      const blob = new Blob([kdbxData], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = currentFilePath || '密码库.kdbx';
      a.click();
      URL.revokeObjectURL(url);
      showMessage('密码库已保存');
    }
  } catch (err) {
    showError(`保存失败: ${err.message}`);
  }
}

// Update the UI with current entries
function updateUI() {
  if (!currentKdbx) {
    entriesList.innerHTML = '<p>请打开或创建一个密码库</p>';
    saveBtn.disabled = true;
    return;
  }

  saveBtn.disabled = false;

  // Get the default group (first group)
  const defaultGroup = currentKdbx.groups[0];
  if (!defaultGroup) {
    entriesList.innerHTML = '<p>密码库中没有组</p>';
    return;
  }

  // Get entries in the default group (non-recursive for simplicity)
  const entries = defaultGroup.entries;

  if (entries.length === 0) {
    entriesList.innerHTML = '<p>该组中没有条目</p>';
    return;
  }

  // Build entries list
  let html = '';
  entries.forEach((entry, index) => {
    const title = entry.fields.get('Title') || '(无标题)';
    const username = entry.fields.get('UserName') || '';
    const password = entry.fields.get('Password') || '';

    html += `
      <div style="border-bottom: 1px solid #eee; padding: 10px; cursor: pointer;" data-index="${index}">
        <div><strong>标题:</strong> ${title}</div>
        <div><strong>用户名:</strong> ${username}</div>
        <div style="margin-top: 4px; font-size: 0.9em; color: #666;">
          双击以编辑 | 点击复制用户名/密码
        </div>
      </div>
    `;
  });

  entriesList.innerHTML = html;

  // Add event listeners for copy and edit
  document.querySelectorAll('#entriesList div[data-index]').forEach(div => {
    div.addEventListener('click', handleEntryClick);
    div.addEventListener('dblclick', handleEntryDoubleClick);
  });
}

// Handle single click: copy username or password based on where clicked
function handleEntryClick(e) {
  const index = parseInt(e.currentTarget.dataset.index);
  const entry = currentKdbx.groups[0].entries[index];

  // Determine if click was on username or password area (simple: if click offsetX < half width => username else password)
  const rect = e.currentTarget.getBoundingClientRect();
  const clickX = e.clientX - rect.left;
  const halfWidth = rect.width / 2;
  const field = clickX < halfWidth ? 'username' : 'password';

  let value = '';
  if (field === 'username') {
    value = entry.fields.get('UserName') || '';
  } else if (field === 'password') {
    value = entry.fields.get('Password') || '';
  }

  if (value) {
    window.ztoolsPlugin.copyText(value);
    // Visual feedback
    e.currentTarget.style.background = '#d4edda';
    setTimeout(() => {
      e.currentTarget.style.background = '';
    }, 300);
    showTextCopied(`${field === 'username' ? '用户名' : '密码'} 已复制`);
  } else {
    showError('该字段为空');
  }
}

// Handle double click: edit entry
async function handleEntryDoubleClick(e) {
  const index = parseInt(e.currentTarget.dataset.index);
  const entry = currentKdbx.groups[0].entries[index];

  // Prompt for new title, username, password, notes
  const title = await promptInput('编辑标题:', entry.fields.get('Title') || '');
  if (title === null) return; // cancelled
  const username = await promptInput('编辑用户名:', entry.fields.get('UserName') || '');
  if (username === null) return;
  const password = await promptInput('编辑密码:', entry.fields.get('Password') || '', true);
  if (password === null) return;
  const notes = await promptInput('编辑备注:', entry.fields.get('Notes') || '');
  if (notes === null) return;

  // Update entry fields
  entry.setField('Title', title);
  entry.setField('UserName', username);
  entry.setField('Password', password);
  entry.setField('Notes', notes);

  // Update UI
  updateUI();
  showMessage('条目已更新');
}

// Prompt for input (text or password)
function promptInput(message, defaultValue = '', isPassword = false) {
  return new Promise((resolve) => {
    const dialog = document.createElement('div');
    dialog.style.position = 'fixed';
    dialog.style.top = '0';
    dialog.style.left = '0';
    dialog.style.width = '100%';
    dialog.style.height = '100%';
    dialog.style.background = 'rgba(0,0,0,0.5)';
    dialog.style.display = 'flex';
    dialog.style.alignItems = 'center';
    dialog.style.justifyContent = 'center';
    dialog.style.zIndex = '1000';

    const form = document.createElement('div');
    form.style.background = '#fff';
    form.style.padding = '20px';
    form.style.borderRadius = '8px';
    form.style.width = '300px';
    form.style.boxShadow = '0 4px 12px rgba(0,0,0,0.15)';

    const label = document.createElement('label');
    label.textContent = message;
    label.style.display = 'block';
    label.style.marginBottom = '10px';

    const input = document.createElement('input');
    input.type = isPassword ? 'password' : 'text';
    input.placeholder = defaultValue ? defaultValue : '请输入内容';
    input.value = defaultValue;
    input.style.width = '100%';
    input.style.padding = '8px';
    input.style.marginBottom = '15px';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        submit();
      }
    });

    const buttons = document.createElement('div');
    buttons.style.display = 'flex';
    buttons.style.justifyContent = 'space-between';

    const okBtn = document.createElement('button');
    okBtn.textContent = '确定';
    okBtn.style.padding = '8px 16px';
    okBtn.addEventListener('click', submit);

    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = '取消';
    cancelBtn.style.padding = '8px 16px';
    cancelBtn.addEventListener('click', () => {
      document.body.removeChild(dialog);
      resolve(null);
    });

    buttons.appendChild(okBtn);
    buttons.appendChild(cancelBtn);
    form.appendChild(label);
    form.appendChild(input);
    form.appendChild(buttons);
    dialog.appendChild(form);
    document.body.appendChild(dialog);
    input.focus();
    input.select();

    function submit() {
      const value = input.value;
      document.body.removeChild(dialog);
      resolve(value);
    }
  });
}

// Show temporary message
function showMessage(msg) {
  const oldTitle = document.title;
  document.title = msg;
  setTimeout(() => {
    document.title = oldTitle;
  }, 2000);
}

// Show error message
function showError(msg) {
  alert('错误: ' + msg);
}

// Show copied text feedback
function showTextCopied(msg) {
  const toast = document.createElement('div');
  toast.textContent = msg;
  toast.style.position = 'fixed';
  toast.style.bottom = '20px';
  toast.style.left = '50%';
  toast.style.transform = 'translateX(-50%)';
  toast.style.background = '#333';
  toast.style.color = '#fff';
  toast.style.padding = '10px 20px';
  toast.style.borderRadius = '4px';
  toast.style.zIndex = '1000';
  document.body.appendChild(toast);
  setTimeout(() => {
    document.body.removeChild(toast);
  }, 1500);
}

// Initialize on plugin enter
if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
  window.ztools.onPluginEnter(function(param) {
    if (!container) {
      initUI();
    }
    // Set subinput for future use (e.g., to enter file path or search)
    window.ztools.setSubInput(
      (text) => {
        // Handle subinput text (e.g., search, open file path)
        console.log('Subinput:', text);
      },
      '输入文件路径或搜索...'
    );
  });
} else {
  // Fallback: initialize directly if ztools API not available
  initUI();
}
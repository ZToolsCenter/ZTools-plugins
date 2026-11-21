// ===== ZTools KeePass Plugin =====

let currentKdbx = null;
let currentFilePath = null;

function initUI() {
  const container = document.getElementById('app') || document.body;
  container.innerHTML = `
    <div style="padding: 20px; font-family: sans-serif;">
      <h1>KeePass 密码管理</h1>
      <div style="margin-bottom: 20px;">
        <button id="openBtn">打开密码库</button>
        <button id="newBtn">新建密码库</button>
        <button id="saveBtn" style="margin-left: 10px;" disabled>保存密码库</button>
        <input type="file" id="fileInput" style="display: none;" accept=".kdbx">
      </div>
      <div id="entriesList" style="border: 1px solid #ccc; max-height: 400px; overflow-y: auto;">
        <p>请打开或创建一个密码库</p>
      </div>
    </div>
  `;

  const openBtn = document.getElementById('openBtn');
  const newBtn = document.getElementById('newBtn');
  const saveBtn = document.getElementById('saveBtn');
  const entriesList = document.getElementById('entriesList');
  const fileInput = document.getElementById('fileInput');

  openBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', handleFileSelect);
  newBtn.addEventListener('click', createNewKdbx);
  saveBtn.addEventListener('click', saveKdbx);
}

async function handleFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const arrayBuffer = await file.arrayBuffer();
    const credentials = new window.kdbxweb.KdbxCredentials();
    currentKdbx = await window.kdbxweb.Kdbx.load(arrayBuffer, credentials);
    currentFilePath = file.name;
    updateUI();
    showMessage(`已加载: ${file.name}`);
  } catch (err) {
    showError(`加载失败: ${err.message}`);
  }
}

function createNewKdbx() {
  const credentials = new window.kdbxweb.KdbxCredentials();
  currentKdbx = window.kdbxweb.Kdbx.create(credentials, '新密码库');
  currentFilePath = null;
  updateUI();
  showMessage('已创建新密码库');
}

async function saveKdbx() {
  if (!currentKdbx) return;

  try {
    const kdbxData = await currentKdbx.save();
    const blob = new Blob([kdbxData], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentFilePath || '密码库.kdbx';
    a.click();
    URL.revokeObjectURL(url);
    showMessage('密码库已保存');
  } catch (err) {
    showError(`保存失败: ${err.message}`);
  }
}

function updateUI() {
  const entriesList = document.getElementById('entriesList');
  const saveBtn = document.getElementById('saveBtn');

  if (!currentKdbx) {
    entriesList.innerHTML = '<p>请打开或创建一个密码库</p>';
    saveBtn.disabled = true;
    return;
  }

  saveBtn.disabled = false;

  const defaultGroup = currentKdbx.groups[0];
  if (!defaultGroup) {
    entriesList.innerHTML = '<p>密码库中没有组</p>';
    return;
  }

  const entries = defaultGroup.entries;

  if (entries.length === 0) {
    entriesList.innerHTML = '<p>该组中没有条目</p>';
    return;
  }

  let html = '';
  entries.forEach((entry, index) => {
    const title = entry.fields.get('Title') || '(无标题)';
    const username = entry.fields.get('UserName') || '';
    const password = entry.fields.get('Password') || '';

    html += `
      <div style="border-bottom: 1px solid #eee; padding: 10px;">
        <div><strong>标题:</strong> ${title}</div>
        <div><strong>用户名:</strong> ${username}</div>
        <div>
          <button data-index="${index}" data-field="username" style="margin-right: 5px;">复制用户名</button>
          <button data-index="${index}" data-field="password">复制密码</button>
        </div>
      </div>
    `;
  });

  entriesList.innerHTML = html;

  document.querySelectorAll('#entriesList button').forEach(btn => {
    btn.addEventListener('click', handleCopyBtnClick);
  });
}

function handleCopyBtnClick(e) {
  const index = parseInt(e.target.dataset.index);
  const field = e.target.dataset.field;
  const entry = currentKdbx.groups[0].entries[index];
  let value = '';

  if (field === 'username') {
    value = entry.fields.get('UserName') || '';
  } else if (field === 'password') {
    value = entry.fields.get('Password') || '';
  }

  if (value) {
    window.ztoolsPlugin.copyText(value);
    e.target.textContent = '已复制';
    setTimeout(() => {
      e.target.textContent = field === 'username' ? '复制用户名' : '复制密码';
    }, 1500);
  } else {
    showError('该字段为空');
  }
}

function showMessage(msg) {
  const oldTitle = document.title;
  document.title = msg;
  setTimeout(() => { document.title = oldTitle; }, 2000);
}

function showError(msg) {
  alert('错误: ' + msg);
}

if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
  window.ztools.onPluginEnter(function(param) {
    if (!document.getElementById('app')) {
      initUI();
    }
    window.ztools.setSubInput(
      (text) => { console.log('Subinput:', text); },
      '输入文件路径或搜索...'
    );
  });
} else {
  initUI();
}
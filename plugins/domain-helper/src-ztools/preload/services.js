const crypto = require('node:crypto');
const {open, writeFile} = require('node:fs/promises');
const {extname} = require('node:path');
const {XMLParser, XMLValidator} = require('fast-xml-parser');
const {postNotification, readCertificate, requestProvider, resolveDns} = require('./network');
const {createAcmeSession} = require('./acme');
const {validateSsh, pushCertificateOverSsh} = require('./ssh');

const MAX_FILE_SIZE = 16 * 1024 * 1024;
const validHashAlgorithms = new Set(['md5', 'sha1', 'sha256']);
const validEncodings = new Set(['hex', 'base64', undefined]);

let legacyKey;
function getLegacyKey() {
    // Retain the original derivation to read existing provider and push accounts.
    legacyKey ??= crypto.pbkdf2Sync("ZTools", "happy", 100000, 32, 'sha256');
    return legacyKey;
}

function checkDigest(algorithm, encoding) {
    if (!validHashAlgorithms.has(algorithm) || !validEncodings.has(encoding)) {
        throw new Error('不支持的签名算法');
    }
}

function hash(algorithm, data, encoding) {
    checkDigest(algorithm, encoding);
    return crypto.createHash(algorithm).update(data).digest(encoding);
}

function hmac(algorithm, key, data, encoding) {
    checkDigest(algorithm, encoding);
    return crypto.createHmac(algorithm, key).update(data).digest(encoding);
}

async function openRecordsFile() {
    const paths = window.ztools.showOpenDialog({
        title: '选择记录文件',
        filters: [{name: 'JSON 或者 CSV', extensions: ['json', 'csv']}],
        properties: ['openFile']
    });
    if (!paths?.[0]) return null;

    const path = paths[0];
    const extension = extname(path).toLowerCase();
    if (!['.json', '.csv'].includes(extension)) throw new Error('不支持的文件格式');

    const handle = await open(path, 'r');
    try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new Error('请选择记录文件');
        const {size} = stat;
        if (size > MAX_FILE_SIZE) throw new Error('记录文件过大');
        const buffer = Buffer.alloc(size + 1);
        const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > size) throw new Error('导入时记录文件发生变化');
        return {extension, content: buffer.subarray(0, bytesRead).toString('utf8')};
    } finally {
        await handle.close();
    }
}

async function saveFile(options, data) {
    const extension = extname(options.defaultPath || '').toLowerCase();
    if (!['.csv', '.json', '.zip'].includes(extension) ||
        (typeof data !== 'string' && !ArrayBuffer.isView(data))) {
        throw new Error('不支持的文件格式');
    }
    if (Buffer.byteLength(data) > MAX_FILE_SIZE) throw new Error('导出文件过大');
    const path = window.ztools.showSaveDialog(options);
    if (!path) throw '用户取消下载';
    if (extname(path).toLowerCase() !== extension) throw new Error('保存文件的扩展名不匹配');
    await writeFile(path, data, {mode: 0o600});
    return path;
}

function xml2Json(xml, arrayItems = []) {
    if (typeof xml !== 'string' || xml.length > MAX_FILE_SIZE || /<!DOCTYPE/i.test(xml) ||
        (xml.trim() && XMLValidator.validate(xml) !== true)) {
        throw new Error('无效的 XML 响应');
    }
    const parser = new XMLParser({
        ignoreAttributes: true,
        isArray: (tagName) => arrayItems.includes(tagName)
    });
    return parser.parse(xml);
}

window.preload = Object.freeze({
    hash,
    hmac,
    // 加密函数
    encrypt: function (text) {
        // 创建一个随机初始化向量
        const iv = crypto.randomBytes(16);

        // 创建加密器
        const cipher = crypto.createCipheriv('aes-256-cbc', getLegacyKey(), iv);

        // 加密文本
        let encrypted = cipher.update(text, 'utf8', 'hex');
        encrypted += cipher.final('hex');

        // 返回初始化向量和加密文本
        return iv.toString('hex') + ':' + encrypted;
    },

    // 解密函数
    decrypt: function (encryptedText) {
        // 拆分初始化向量和加密文本
        const parts = encryptedText.split(':');
        const iv = Buffer.from(parts.shift(), 'hex');
        const encrypted = parts.join(':');

        // 创建解密器
        const decipher = crypto.createDecipheriv('aes-256-cbc', getLegacyKey(), iv);

        // 解密文本
        let decrypted = decipher.update(encrypted, 'hex', 'utf8');
        decrypted += decipher.final('utf8');

        return decrypted;
    },

    openRecordsFile,
    saveFile,
    xml2Json,
    resolveDns,
    readCertificate,
    requestProvider,
    postNotification,
    createAcmeSession,
    validateSsh,
    pushCertificateOverSsh
});

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns/promises');
const {isIP} = require('node:net');
const {domainToASCII} = require('node:url');

const MAX_RESPONSE_SIZE = 16 * 1024 * 1024;
const providerHosts = new Set([
    '1.1.1.1', 'alidns.aliyuncs.com', 'domain.aliyuncs.com', 'cas.aliyuncs.com',
    'cdn.aliyuncs.com', 'dns.google', 'cloudflare-dns.com', 'tcp.mk',
    'dnspod.tencentcloudapi.com', 'domain.tencentcloudapi.com', 'api.cloudflare.com',
    'iam.myhuaweicloud.com', 'dns.ap-southeast-1.myhuaweicloud.com', 'route53.amazonaws.com',
    'open.volcengineapi.com', 'spaceship.dev', 'api.west.cn', 'api.ucloud.cn', 'api.qiniu.com'
]);

function validateHostname(input) {
    const hostname = typeof input === 'string' ? input.replace(/^\[(.*)\]$/, '$1') : '';
    if (isIP(hostname)) return hostname;
    const ascii = domainToASCII(hostname);
    if (!ascii || ascii.length > 254 || !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/i.test(ascii) ||
        /[^\p{L}\p{N}\p{M}_.-]/u.test(hostname)) {
        throw new Error('无效的域名');
    }
    return ascii;
}

function sendRequest(transport, options, body, parseJson, timeout) {
    return new Promise((resolve, reject) => {
        const headers = {...options.headers};
        if (body && options.method === 'DELETE') headers['Content-Length'] = Buffer.byteLength(body);

        const request = transport.request({...options, headers}, (response) => {
            const chunks = [];
            let size = 0;
            response.on('error', reject);
            response.on('data', (chunk) => {
                size += chunk.length;
                if (size > MAX_RESPONSE_SIZE) {
                    request.destroy(new Error('服务端响应过大'));
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => {
                try {
                    const contentType = response.headers['content-type'] || '';
                    const charset = contentType.match(/charset=["']?([^;"'\s]+)/i)?.[1] || 'utf-8';
                    let data = new TextDecoder(charset).decode(Buffer.concat(chunks));
                    if (parseJson && contentType.includes('json')) data = JSON.parse(data);
                    resolve({data, headers: response.headers, statusCode: response.statusCode});
                } catch (error) {
                    reject(error);
                }
            });
        });
        const timer = setTimeout(() => request.destroy(new Error('Request timed out')), timeout);
        request.on('close', () => clearTimeout(timer));
        request.on('error', reject);
        request.end(body || undefined);
    });
}

async function requestProvider({hostname, path, method, headers}, body, parseJson, withHeaders) {
    const host = validateHostname(hostname);
    if (!providerHosts.has(host) && !/^[a-z0-9.-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(host)) {
        throw new Error('不支持的服务商地址');
    }
    if (!['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(method) ||
        typeof path !== 'string' || !path.startsWith('/') || path.length > 65536 ||
        (body != null && (typeof body !== 'string' || Buffer.byteLength(body) > MAX_RESPONSE_SIZE))) {
        throw new Error('无效的服务商请求');
    }
    const response = await sendRequest(https, {hostname: host, method, path, headers}, body, parseJson, withHeaders ? 5000 : 10000);
    return withHeaders ? response : response.data;
}

async function postNotification(url, body) {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
        !body || typeof body !== 'object') {
        throw new Error('无效的通知地址或内容');
    }
    const text = JSON.stringify(body);
    if (Buffer.byteLength(text) > 65536) throw new Error('通知内容过长');
    const response = await sendRequest(target.protocol === 'https:' ? https : http, {
        hostname: validateHostname(target.hostname),
        port: target.port || undefined,
        path: target.pathname + target.search,
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text)}
    }, text, true, 10000);
    return response.data;
}

function readCertificate(hostname, port) {
    const host = validateHostname(hostname);
    const targetPort = Number(port);
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
        throw new Error('无效的端口');
    }
    return new Promise((resolve, reject) => {
        // Certificate monitoring also needs to read expired and self-signed certificates.
        const request = https.request({
            hostname: host, port: targetPort, method: 'HEAD', agent: false, rejectUnauthorized: false
        }, (response) => {
            const certificate = response.socket.getPeerCertificate();
            response.resume();
            if (!certificate?.valid_to) {
                reject(new Error('无法获取证书信息'));
                return;
            }
            resolve({valid_to: certificate.valid_to, subjectaltname: certificate.subjectaltname});
        });
        const timer = setTimeout(() => request.destroy(new Error('请求超时，请检查网络连接')), 4000);
        request.on('close', () => clearTimeout(timer));
        request.on('error', reject);
        request.end();
    });
}

const dnsQueries = {A: dns.resolve4, AAAA: dns.resolve6, CNAME: dns.resolveCname, TXT: dns.resolveTxt, NS: dns.resolveNs};

async function resolveDns(hostname, recordType) {
    if (!Object.hasOwn(dnsQueries, recordType)) throw new Error('无效的 DNS 记录类型');
    return dnsQueries[recordType](validateHostname(hostname));
}

module.exports = {requestProvider, postNotification, readCertificate, resolveDns, validateHostname};

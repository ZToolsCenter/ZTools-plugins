export function httpsRequest(options, data, json = false) {
    return preload.requestProvider(options, data, json, false);
}

export function httpsRequestWithResponseHeader(options, data) {
    return preload.requestProvider(options, data, true, true);
}

export function httpGet(url, header = {}) {
    return httpMethod('GET', url, header);
}

export function httpMethod(method, url, headers = {}, data = null) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port) {
        return Promise.reject(new Error('无效的服务商地址'));
    }
    return httpsRequest({
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: method.toUpperCase(),
        headers
    }, data && typeof data === 'object' ? JSON.stringify(data) : data, true);
}

export function httpPost(url, data, header = {}) {
    return httpMethod('POST', url, header, data);
}

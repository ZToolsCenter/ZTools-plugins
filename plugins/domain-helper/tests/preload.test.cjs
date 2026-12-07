const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const https = require('node:https');
const {test} = require('node:test');
const {requestProvider} = require('../src-ztools/preload/network');

function mockResponse(context, checkRequest, body, headers = {'content-type': 'application/json'}) {
    return context.mock.method(https, 'request', (options, receive) => {
        const request = new EventEmitter();
        request.end = sentBody => {
            checkRequest(options, sentBody);
            queueMicrotask(() => {
                const response = new EventEmitter();
                response.statusCode = 200;
                response.headers = headers;
                receive(response);
                response.emit('data', Buffer.from(body));
                response.emit('end');
                request.emit('close');
            });
        };
        return request;
    });
}

test('服务商桥接保留 DNS 写入请求的路径、鉴权头、请求体和响应', async context => {
    const body = '{"type":"A","name":"example.com","content":"192.0.2.1"}';
    mockResponse(context, (options, sentBody) => {
        assert.equal(options.hostname, 'api.cloudflare.com');
        assert.equal(options.path, '/client/v4/zones/test-zone/dns_records');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers.Authorization, 'Bearer fixture');
        assert.equal(sentBody, body);
    }, '{"success":true,"result":{"id":"fixture"}}');

    const response = await requestProvider({
        hostname: 'api.cloudflare.com',
        path: '/client/v4/zones/test-zone/dns_records',
        method: 'POST',
        headers: {Authorization: 'Bearer fixture'}
    }, body, true, false);
    assert.deepEqual(response, {success: true, result: {id: 'fixture'}});
});

test('需要响应头的服务商可以读取凭据头与 HTTP 状态', async context => {
    mockResponse(context, () => {}, '{"token":{}}', {
        'content-type': 'application/json',
        'x-subject-token': 'fixture'
    });

    const result = await requestProvider({
        hostname: 'iam.myhuaweicloud.com',
        path: '/v3/auth/tokens',
        method: 'POST',
        headers: {'Content-Type': 'application/json'}
    }, '{}', true, true);
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['x-subject-token'], 'fixture');
    assert.deepEqual(result.data, {token: {}});
});

test('服务商桥接拒绝未知地址和无效响应', async context => {
    const request = mockResponse(context, () => {}, '{"invalid"');
    await assert.rejects(requestProvider({
        hostname: 'example.com',
        path: '/',
        method: 'GET'
    }), /不支持的服务商地址/);
    assert.equal(request.mock.callCount(), 0);
    await assert.rejects(requestProvider({
        hostname: 'api.cloudflare.com',
        path: '/client/v4/zones',
        method: 'GET'
    }, null, true), SyntaxError);
});

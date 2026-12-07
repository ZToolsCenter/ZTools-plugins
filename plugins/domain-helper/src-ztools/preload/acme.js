const acme = require('acme-client');

class AcmeClient {
    constructor() {
        this.client = null;
        this.accountKey = null;
        this.accountUrl = null;
        this.ca = null
    }

    async init(email, accountKey, accountUrl, ca, ext) {
        if (!['letsencrypt', 'zerossl', 'google'].includes(ca)) throw new Error('不支持的证书颁发机构');
        this.ca = ca;
        const directoryUrl = acme.directory[ca].production;
        if (accountUrl) this.validateCaUrl(accountUrl);
        try {

            if (!accountKey) {
                accountKey = await acme.crypto.createPrivateKey();
            }

            this.accountKey = accountKey;

            let options = {
                directoryUrl,
                accountKey: this.accountKey,
            }
            if (ext?.kid && ext?.hmacKey) {
                options.externalAccountBinding = {
                    kid: ext.kid,
                    hmacKey: ext.hmacKey
                }
            }
            if (accountUrl) {
                options.accountUrl = accountUrl;
            }

            this.client = new acme.Client(options);
            if (ext?.proxy) {
                const proxy = new URL(`http://${ext.proxy}`);
                if (proxy.username || proxy.password || proxy.pathname !== '/' || proxy.search || proxy.hash) {
                    throw new Error('无效的 ACME 代理地址');
                }
                const proxyConfig = {
                    host: proxy.hostname,
                    port: Number(proxy.port || 80),
                    protocol: 'http'
                };
                // Apply the proxy only to this ACME account's requests.
                const request = this.client.http.request.bind(this.client.http);
                this.client.http.request = (url, method, options) =>
                    request(url, method, {...options, proxy: proxyConfig});
            }

            if (!accountUrl) {
                await this.client.createAccount({
                    termsOfServiceAgreed: true,
                    contact: [`mailto:${email}`],
                });
            }
            // 返回账户信息
            this.accountUrl = this.client.getAccountUrl();
            return {
                accountKey: this.accountKey.toString(),
                accountUrl: this.accountUrl
            }
        } catch (error) {
            throw error;
        }
    }

    validateCaUrl(url) {
        const expected = new URL(acme.directory[this.ca].production);
        const target = new URL(url);
        if (target.origin !== expected.origin || target.username || target.password) {
            throw new Error('证书订单地址与颁发机构不匹配');
        }
    }

    async getOrderStatus(order) {
        this.validateCaUrl(order.url);
        try {
            // 确保客户端已初始化
            if (!this.client) {
                throw new Error('ACME client not initialized');
            }

            // 使用订单URL获取状态
            return await this.client.getOrder({url: order.url});
        } catch (error) {
            if (error.message.includes('Replay Nonce')) {
                // 如果是 nonce 错误，可能需要重新初始化客户端
                throw new Error('订单状态已过期，请重新申请证书');
            }
            throw error;
        }
    }

    // 初始化订单
    async initOrder(domains) {
        try {
            const order = await this.createOrder(domains, () => {
            }, () => {
            });
            const authorizations = await this.client.getAuthorizations(order);

            const challenges = [];
            for (const authz of authorizations) {
                const challenge = authz.challenges.find(c => c.type === 'dns-01');
                if (!challenge) {
                    throw new Error('DNS-01 challenge not found');
                }
                const keyAuthorization = await this.client.getChallengeKeyAuthorization(challenge);
                challenges.push({
                    authz,
                    challenge,
                    keyAuthorization,
                    domain: authz.identifier.value,
                    status: 'pending'
                });
            }
            // 获取账户URL
            return {
                order,
                authorizations,
                challenges,
                accountKey: this.accountKey.toString(), // 返回accountKey
                accountUrl: this.accountUrl,
                ca: this.ca
            };
        } catch (error) {
            throw error;
        }
    }

    // 验证单个域名的ACME挑战
    async verifyDomainChallenge(authz, challenge, email, waitTime = 0) {
        this.validateCaUrl(challenge.url);
        try {
            // 添加延时等待DNS记录传播
            if (waitTime > 0) {
                await new Promise(resolve => setTimeout(resolve, waitTime * 1000));
            }
            await this.client.verifyChallenge(authz, challenge);
            await this.client.completeChallenge(challenge);
            await this.client.waitForValidStatus(challenge);
            return true;
        } catch (e) {
            throw e
        }
    }


    // 最终签发证书
    async finalizeCertificate(order, domains, keyType, reNew = null) {
        this.validateCaUrl(order.url);
        this.validateCaUrl(order.finalize);
        try {
            return await this.finalizeOrder(order, domains, () => {
            }, () => {
            }, keyType, reNew);
        } catch (e) {
            throw e;
        }
    }

    async createOrder(domains, onStage, onError) {
        try {
            // 确保 domains 是数组
            const domainArray = Array.isArray(domains) ? domains : [domains];

            onStage('createOrder');
            return await this.client.createOrder({
                identifiers: domainArray.map(domain => ({
                    type: 'dns',
                    value: domain
                }))
            });
        } catch (error) {
            onError('createOrder', error);
            throw error;
        }
    }

    async getPK(type) {
        switch (type) {
            case "ECC-256":
                return await acme.crypto.createPrivateEcdsaKey("P-256");
            case "ECC-384":
                return await acme.crypto.createPrivateEcdsaKey("P-384");
            case "RSA-2048":
                return await acme.crypto.createPrivateRsaKey(2048);
            case "RSA-3072":
                return await acme.crypto.createPrivateRsaKey(3072);
            case "RSA-4096":
                return await acme.crypto.createPrivateRsaKey(4096);
            case "ECC-521":
                return await acme.crypto.createPrivateEcdsaKey("P-521");
            default:
                throw new Error(`Unsupported key type: ${type}`);
        }
    }

    async finalizeOrder(order, domain, onStage, onError, keyType = "ECC-256", reNew = null) {
        try {
            onStage('createCsr');
            const {key, csr} = await this.createCsrAndKey(domain, keyType, reNew);
            onStage('finalizeOrder');
            const finalized = await this.client.finalizeOrder(order, csr);

            onStage('getCertificate');
            const cert = await this.client.getCertificate(finalized);

            return {cert: cert.toString(), csr, key};
        } catch (error) {
            onError('finalizeOrder', error);
            throw error;
        }
    }

    async createCsrAndKey(domains, keyType, reNew) {
        if (reNew) {
            return {key: reNew.key, csr: reNew.csr};
        } else {
            // 确保 domains 是数组
            const domainArray = Array.isArray(domains) ? domains : [domains];
            const [key, csr] = await acme.crypto.createCsr({
                altNames: domainArray,
            }, await this.getPK(keyType));
            return {key: key.toString(), csr: csr.toString()};
        }
    }

}

function createAcmeSession() {
    const client = new AcmeClient();
    return Object.freeze({
        init: client.init.bind(client),
        getOrderStatus: client.getOrderStatus.bind(client),
        initOrder: client.initOrder.bind(client),
        verifyDomainChallenge: client.verifyDomainChallenge.bind(client),
        finalizeCertificate: client.finalizeCertificate.bind(client)
    });
}

module.exports = {createAcmeSession};

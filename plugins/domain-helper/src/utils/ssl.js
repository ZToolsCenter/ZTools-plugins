import {X509Certificate} from '@peculiar/x509';

export default class AcmeClient {
    #session = preload.createAcmeSession();

    init(...args) {
        return this.#session.init(...args);
    }

    getOrderStatus(order) {
        return this.#session.getOrderStatus(order);
    }

    initOrder(domains) {
        return this.#session.initOrder(domains);
    }

    verifyDomainChallenge(...args) {
        return this.#session.verifyDomainChallenge(...args);
    }

    async finalizeCertificate(...args) {
        const result = await this.#session.finalizeCertificate(...args);
        const certificate = new X509Certificate(result.cert);
        return {
            ...result,
            issuer: certificate.issuer,
            validFrom: certificate.notBefore,
            validTo: certificate.notAfter
        };
    }
}

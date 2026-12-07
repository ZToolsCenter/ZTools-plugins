import {IPushStrategy} from './IPushStrategy.js';

export class SSHPushStrategy extends IPushStrategy {
    async validate(config) {
        try {
            return await preload.validateSsh(config);
        } catch (error) {
            throw new Error(`SSH连接验证失败: ${error.message}`);
        }
    }

    async push(config, certData, oncall) {
        try {
            return await preload.pushCertificateOverSsh(config, certData, oncall);
        } catch (error) {
            oncall?.('error', {msg: error.toString()});
            throw new Error(`推送失败: ${error.message}`);
        }
    }
}

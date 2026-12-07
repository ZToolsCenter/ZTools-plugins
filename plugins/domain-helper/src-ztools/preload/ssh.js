const {NodeSSH} = require('node-ssh');
const {validateHostname} = require('./network');

async function withSsh(config, operation) {
    const port = Number(config.port || 22);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !config.username) {
        throw new Error('无效的 SSH 端口或用户名');
    }
    const ssh = new NodeSSH();
    try {
        await ssh.connect({
            host: validateHostname(config.host),
            port,
            username: config.username,
            password: config.password,
            privateKey: config.privateKey,
            readyTimeout: 10000
        });
        return await operation(ssh);
    } finally {
        ssh.dispose();
    }
}

async function validateSsh(config) {
    return withSsh(config, () => true);
}

function quote(value) {
    return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

async function runCommand(ssh, command) {
    const result = await ssh.execCommand(command);
    if (result.code !== 0) throw new Error(result.stderr || 'SSH 命令执行失败');
}

async function pushCertificateOverSsh(config, certData, notify = () => {}) {
    const files = [[config.certPath, certData.cert], [config.keyPath, certData.key]];
    for (const [path, content] of files) {
        if (typeof path !== 'string' || !path.trim() || /[\0\r\n]/.test(path) ||
            typeof content !== 'string' || !content || Buffer.byteLength(content) > 1024 * 1024) {
            throw new Error('证书或目标路径无效');
        }
    }

    return withSsh(config, async (ssh) => {
        notify('connected', {msg: '连接服务器成功 🎉'});
        if (config.beforePushCommand) {
            notify('beforePushCommand', {msg: '开始执行命令'});
            await runCommand(ssh, config.beforePushCommand);
            notify('afterPushCommand', {msg: '命令执行成功 🎉'});
        }
        notify('beforePush', {msg: '开始推送证书文件'});
        try {
            const sftp = await ssh.requestSFTP();
            try {
                for (const [path, content] of files) {
                    await new Promise((resolve, reject) => {
                        sftp.writeFile(path, content, {mode: 0o600}, (error) => error ? reject(error) : resolve());
                    });
                }
            } finally {
                sftp.end();
            }
            notify('afterPush', {msg: '证书文件推送成功 🎉'});
        } catch {
            notify('error', {msg: '证书sftp推送失败，尝试其他方式推送'});
            notify('beforeAlternativePush', {msg: '开始使用SSH命令行方式推送证书'});
            for (const [path, content] of files) {
                const output = quote(path.startsWith('-') ? './' + path : path);
                await runCommand(ssh, `umask 077 && mkdir -p -- "$(dirname -- ${output})" && printf '%s' ${quote(content)} > ${output} && chmod 600 -- ${output}`);
            }
            notify('afterAlternativePush', {msg: '通过SSH命令行推送证书成功 🎉'});
        }
        if (config.restartCommand) {
            notify('beforeCommand', {msg: '开始执行命令'});
            await runCommand(ssh, config.restartCommand);
            notify('afterCommand', {msg: '命令执行成功 🎉'});
        }
        notify('success', {msg: '证书推送完成 🎉'});
        return true;
    });
}

module.exports = {validateSsh, pushCertificateOverSsh};

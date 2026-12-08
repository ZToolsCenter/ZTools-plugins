import {expect, test, _electron as electron} from '@playwright/test';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const pluginRoot = path.join(projectRoot, 'src-ztools');
const settingsUrl = 'internal-plugins/setting/index.html';
const originalRoot = process.env.DOMAIN_HELPER_ORIGINAL_ROOT;

async function inView(app, urlPrefix, script) {
    return app.evaluate(({webContents}, {urlPrefix, script}) => {
        const view = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(urlPrefix) ||
            (urlPrefix.startsWith('internal-plugins/') && contents.getURL().includes(urlPrefix)));
        if (!view || view.isLoading()) return null;
        return view.executeJavaScript(script);
    }, {urlPrefix, script});
}

async function attachView(app, urlPrefix, testInfo, name) {
    const png = await app.evaluate(async ({webContents}, urlPrefix) => {
        const view = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(urlPrefix));
        await view.executeJavaScript(`(async () => {
            await document.fonts.ready;
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            await frame();
            await frame();
            const animations = document.getAnimations().filter(animation =>
                animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime));
            await Promise.allSettled(animations.map(animation => animation.finished));
            await frame();
        })()`);
        const image = await view.capturePage();
        if (image.getSize().width < 400 || image.getSize().height < 200) throw new Error('插件视图未正常展开');
        return image.toPNG().toString('base64');
    }, urlPrefix);
    const file = testInfo.outputPath(name + '.png');
    await fs.writeFile(file, Buffer.from(png, 'base64'));
    await testInfo.attach(name, {path: file, contentType: 'image/png'});
}

async function launchHost(dataRoot, theme) {
    const executablePath = process.env.ZTOOLS_E2E_EXECUTABLE_PATH;
    if (!executablePath || !path.isAbsolute(executablePath)) {
        throw new Error('请从 Vibe Coding 运行，或提供当前 ZTools 的绝对可执行路径');
    }
    await fs.access(executablePath, constants.X_OK);
    const appRoot = process.env.ZTOOLS_E2E_APP_ROOT;
    const app = await electron.launch({
        executablePath,
        args: appRoot ? [appRoot] : [],
        colorScheme: null,
        env: {
            ...process.env,
            ZTOOLS_DATA_ROOT: dataRoot,
            ZTOOLS_LEGACY_USER_DATA_PATH: path.join(dataRoot, 'legacy'),
            ZTOOLS_E2E: '1'
        }
    });
    await app.evaluate(({nativeTheme}, theme) => { nativeTheme.themeSource = theme; }, theme);
    return app;
}

async function openPlugin(app, root, manifest, {install = true} = {}) {
    const window = await app.firstWindow();
    const search = window.locator('.search-input');
    await expect(search).toBeVisible();
    await search.fill('通用设置');
    await window.locator('.app-item, .list-item').filter({hasText: '通用设置'}).first().click();
    await expect.poll(() => inView(app, settingsUrl, 'Boolean(window.ztools?.internal)')).toBe(true);
    if (install) {
        const configPath = path.join(root, 'plugin.json');
        const imported = await inView(app, settingsUrl, `ztools.internal.importDevPlugin(${JSON.stringify(configPath)})`);
        expect(imported).toMatchObject({success: true});
        const installed = await inView(app, settingsUrl, `ztools.internal.installDevPlugin(${JSON.stringify(manifest.name)})`);
        expect(installed).toMatchObject({success: true});
    }
    const launched = await inView(app, settingsUrl, `ztools.internal.launch(${JSON.stringify({
        path: root,
        type: 'plugin',
        name: manifest.title,
        param: {code: manifest.features[0].code, type: 'text', payload: ''}
    })})`);
    expect(launched).toMatchObject({success: true});
}

async function preparePlugin(source, root) {
    await fs.cp(source, root, {recursive: true});
    const manifestPath = path.join(root, 'plugin.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    delete manifest.development;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    return manifest;
}

const pages = [
    ['ssl/records', '暂无申请记录'],
    ['ssl/monitor', '暂无监控域名'],
    ['account', '暂无账号信息'],
    ['push-platform', '暂无推送平台信息'],
    ['settings', '主题颜色'],
    ['notifications', '标记已读']
];

for (const [edition, source] of [['vue3', pluginRoot], ['original', originalRoot]]) {
    test(`${edition} 生产插件在 ZTools 中显示并响应交互`, async ({}, testInfo) => {
        test.skip(!source, '对照发布包可通过 DOMAIN_HELPER_ORIGINAL_ROOT 提供');
        const dataRoot = testInfo.outputPath('data');
        const root = path.join(dataRoot, 'plugin');
        const manifest = await preparePlugin(source, root);
        const url = pathToFileURL(path.join(root, manifest.main)).href;
        let app;

        try {
            app = await launchHost(dataRoot, 'light');
            await openPlugin(app, root, manifest);
            const run = script => inView(app, url, script);
            const readText = () => run('document.body.innerText');
            await expect.poll(readText).toContain('暂未绑定域名');
            await attachView(app, url, testInfo, 'domains-light');
            await run('document.querySelector(".addBtn").click()');
            await expect.poll(() => run('location.hash')).toBe('#/account');
            await expect.poll(readText).toContain('暂无账号信息');
            await expect.poll(() => run('Boolean(document.querySelector(".ant-message-notice"))')).toBe(false);

            for (const [index, [route, expectedText]] of pages.entries()) {
                await run(`document.querySelectorAll('.menu-item')[${index + 1}].click()`);
                await expect.poll(() => run('location.hash')).toBe('#/' + route);
                await expect.poll(readText).toContain(expectedText);
                await expect.poll(() => run('Boolean(document.querySelector(".ant-spin-spinning, .ant-spin-blur"))')).toBe(false);
                await attachView(app, url, testInfo, route.replace('/', '-'));
            }

            await app.evaluate(({nativeTheme}) => { nativeTheme.themeSource = 'dark'; });
            await run('document.querySelector(".menu-item").click()');
            await expect.poll(readText).toContain('暂未绑定域名');
            await expect.poll(() => run('getComputedStyle(document.querySelector(".app-container")).backgroundColor')).toBe('rgb(20, 20, 20)');
            await attachView(app, url, testInfo, 'domains-dark');

            // A fake local account opens the add-domain form without contacting a provider.
            const require = createRequire(import.meta.url);
            let account;
            globalThis.window = {};
            try {
                const preloadPath = path.join(pluginRoot, 'preload/services.js');
                delete require.cache[require.resolve(preloadPath)];
                require(preloadPath);
                account = window.preload.encrypt(JSON.stringify({tag: '测试账号', cloud_key: 'ali', tokens: []}));
            } finally {
                delete globalThis.window;
            }
            await run(`ztools.dbStorage.setItem('account/test', ${JSON.stringify(account)})`);
            await app.evaluate(({nativeTheme}) => { nativeTheme.themeSource = 'light'; });
            await expect.poll(() => run('getComputedStyle(document.querySelector(".app-container")).backgroundColor')).toBe('rgb(255, 255, 255)');
            await run('document.querySelector(".addBtn").click()');
            await expect.poll(readText).toContain('手动添加域名');
            await attachView(app, url, testInfo, 'add-domain');
            await run('document.querySelector(".ant-modal-footer button").click()');
            await expect.poll(readText).not.toContain('手动添加域名');

            if (edition === 'vue3') {
                expect(await run(`preload.decrypt(preload.encrypt('测试'))`)).toBe('测试');

                const input = path.join(dataRoot, 'records.json');
                const output = path.join(dataRoot, 'records-export.json');
                const record = {Name: '@', Type: 'A', Value: '192.0.2.1', TTL: 600};
                const content = JSON.stringify([record]);
                await fs.writeFile(input, content);
                await app.evaluate(({dialog}, files) => {
                    dialog.showOpenDialog = async () => ({canceled: false, filePaths: [files.input]});
                    dialog.showSaveDialog = async () => ({canceled: false, filePath: files.output});
                }, {input, output});
                expect(await run('preload.openRecordsFile()')).toEqual({extension: '.json', content});
                expect(await run(`preload.saveFile({defaultPath: 'records-export.json'}, ${JSON.stringify(content)})`)).toBe(output);
                expect(await fs.readFile(output, 'utf8')).toBe(content);

                const server = createServer(async (request, response) => {
                    const chunks = [];
                    for await (const chunk of request) chunks.push(chunk);
                    response.setHeader('Content-Type', 'application/json');
                    response.end(JSON.stringify({method: request.method, ...JSON.parse(Buffer.concat(chunks))}));
                });
                await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
                try {
                    const endpoint = `http://127.0.0.1:${server.address().port}/notifications`;
                    expect(await run(`preload.postNotification(${JSON.stringify(endpoint)}, {title: '测试'})`))
                        .toEqual({method: 'POST', title: '测试'});
                } finally {
                    await new Promise(resolve => server.close(resolve));
                }
                await run('document.querySelector(".expand-button").click()');
                await expect.poll(() => run('document.querySelector(".side-menu").classList.contains("expanded")')).toBe(true);
                await app.close();
                app = await launchHost(dataRoot, 'light');
                await openPlugin(app, root, manifest, {install: false});
                await expect.poll(() => inView(app, url, 'document.querySelector(".side-menu")?.classList.contains("expanded")')).toBe(true);
            }
        } finally {
            await app?.close();
            await fs.rm(dataRoot, {recursive: true, force: true});
        }
    });
}

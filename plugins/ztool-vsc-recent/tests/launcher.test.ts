import { describe, it, expect } from 'vitest';
import { createLaunchPlan, resolveWindowsCodeExecutable } from '../src/launcher/vscode-stable';
import type { RecentItem } from '../src/types';

const item = (over: Partial<RecentItem> = {}): RecentItem => ({
  id: 'id',
  kind: 'folder',
  title: 'proj',
  subtitle: 'C:\\proj',
  rawPath: 'C:\\proj',
  exists: true,
  ...over,
});

const onlyExisting = (...paths: string[]) => (p: string) => paths.includes(p);

describe('resolveWindowsCodeExecutable', () => {
  it('derives Code.exe from the code.cmd on PATH when VSCode is installed off the standard drive', async () => {
    const exe = 'D:\\Program Files\\Microsoft VS Code\\Code.exe';
    const found = await resolveWindowsCodeExecutable({
      env: {},
      exists: onlyExisting(exe),
      whereOutput: 'D:\\Program Files\\Microsoft VS Code\\bin\\code\r\nD:\\Program Files\\Microsoft VS Code\\bin\\code.cmd\r\n',
    });
    expect(found).toBe(exe);
  });

  it('falls back to the standard install dirs', async () => {
    const exe = 'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe';
    const found = await resolveWindowsCodeExecutable({
      env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
      exists: onlyExisting(exe),
      whereOutput: '',
    });
    expect(found).toBe(exe);
  });

  it('returns null when nothing exists', async () => {
    expect(await resolveWindowsCodeExecutable({ env: {}, exists: () => false, whereOutput: '' })).toBeNull();
  });
});

describe('createLaunchPlan', () => {
  it('windows: runs Code.exe directly with the raw path (no shell)', async () => {
    const plan = await createLaunchPlan(item(), {
      platform: 'win32',
      env: {},
      windowsCodeExecutable: 'C:\\VSCode\\Code.exe',
    });
    expect(plan).toEqual({
      command: 'C:\\VSCode\\Code.exe',
      args: ['C:\\proj'],
      detached: true,
      waitForExit: false,
    });
  });

  it('windows: remote entries go through --folder-uri', async () => {
    const plan = await createLaunchPlan(item({ kind: 'remote', rawPath: 'vscode-remote://wsl+Ubuntu/home/me/x' }), {
      platform: 'win32',
      env: {},
      windowsCodeExecutable: 'C:\\VSCode\\Code.exe',
    });
    expect(plan.args).toEqual(['--folder-uri', 'vscode-remote://wsl+Ubuntu/home/me/x']);
  });

  it('windows: missing Code.exe rejects instead of silently doing nothing', async () => {
    await expect(createLaunchPlan(item(), { platform: 'win32', env: {}, windowsCodeExecutable: null }))
      .rejects.toThrow(/Code\.exe/);
  });

  it('macOS: local folders open through LaunchServices', async () => {
    const plan = await createLaunchPlan(item({ rawPath: '/Users/me/proj' }), { platform: 'darwin', env: {} });
    expect(plan.command).toBe('/usr/bin/open');
    expect(plan.args).toEqual(['-b', 'com.microsoft.VSCode', '/Users/me/proj']);
  });

  it('linux: uses the code command and waits for it to exit', async () => {
    const plan = await createLaunchPlan(item({ rawPath: '/home/me/proj' }), { platform: 'linux', env: {} });
    expect(plan).toMatchObject({ command: 'code', args: ['/home/me/proj'], waitForExit: true });
  });
});

describe('openInVSCode spawn options', () => {
  it('never hides the VSCode window (cold start would stay invisible)', async () => {
    const { openInVSCode } = await import('../src/launcher/vscode-stable');
    const { EventEmitter } = await import('events');
    const seen: any[] = [];

    const fakeSpawn = ((cmd: string, args: string[], opts: any) => {
      seen.push({ cmd, args, opts });
      const child: any = new EventEmitter();
      child.unref = () => {};
      setTimeout(() => child.emit('spawn'), 0);
      return child;
    }) as any;

    const res = await openInVSCode(item(), {
      platform: 'win32',
      env: {},
      windowsCodeExecutable: 'C:\\VSCode\\Code.exe',
      spawnProcess: fakeSpawn,
    });

    expect(res).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0].opts.windowsHide).not.toBe(true);
    expect(seen[0].opts.shell).toBe(false);
  });
});

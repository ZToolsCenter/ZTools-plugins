#!/usr/bin/env python3
"""通过 GitHub API 发布 ZTools 插件（与 ztools-plugin-cli publish 等价）。

在 git 批量传输不可用的网络环境下，复刻 ztools-plugin-cli publish 的完整行为：
1. 校验插件项目（plugin.json / CHANGELOG / Logo）
2. 基于 fork 的 main 创建 plugins/<name>/ 内容提交
3. 在 fork 上创建/更新 plugin/<name> 分支
4. 向 ZToolsCenter/ZTools-plugins 创建（或更新）草稿 PR

仅使用 api.github.com（网络受限时该域名仍稳定可达），不需要 git 传输。
"""

from __future__ import annotations

import base64
import json
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

FORK = 'iniak/ZTools-plugins'
UPSTREAM = 'ZToolsCenter/ZTools-plugins'
API = 'https://api.github.com'
CLI_VERSION = '1.3.2'

IGNORE_DIRS = {
    '.git', 'node_modules', 'dist', 'build', '.next', '.turbo', '.cache',
    'coverage', '.vscode', '.idea', '.parcel-cache',
    # 本地构建/测试产物，不应进入发布仓库
    'test-results', 'playwright-report',
}
IGNORE_FILE_PATTERNS = [
    re.compile(r'^\.DS_Store$'),
    re.compile(r'\.log$'),
    re.compile(r'^\.env(\..+)?$'),
    re.compile(r'^npm-debug\.log.*$'),
]

CONFIG_FILE = Path.home() / '.config' / 'ztools' / 'cli-config.json'


def load_token() -> str:
    config = json.loads(CONFIG_FILE.read_text(encoding='utf-8'))
    return config['github']['access_token']


def api(method: str, path: str, payload: dict | None = None, retries: int = 3):
    """调用 GitHub API，网络错误时重试。"""
    data = json.dumps(payload).encode() if payload is not None else None
    last_error: Exception | None = None
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(f'{API}{path}', method=method, data=data)
        req.add_header('Authorization', f'Bearer {TOKEN}')
        req.add_header('Accept', 'application/vnd.github+json')
        req.add_header('User-Agent', 'zTools-CLI')
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                body = resp.read().decode('utf-8')
                return json.loads(body) if body else {}
        except urllib.error.HTTPError as e:
            detail = e.read().decode('utf-8', 'replace')[:400]
            if e.code == 404:
                raise
            raise RuntimeError(f'HTTP {e.code} {method} {path}: {detail}') from e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last_error = e
            print(f'  ⚠ 网络错误（第 {attempt} 次），重试: {e}')
            time.sleep(3 * attempt)
    raise RuntimeError(f'网络请求多次失败: {method} {path}: {last_error}')


def validate_plugin(plugin_json_path: Path) -> dict:
    """校验插件项目，返回 plugin.json 内容。"""
    config = json.loads(plugin_json_path.read_text(encoding='utf-8'))
    for field in ('name', 'title', 'version'):
        if not config.get(field):
            raise SystemExit(f'plugin.json 缺少 {field} 字段')
    if not re.fullmatch(r'[a-z][a-z0-9-]*[a-z0-9]', config['name']):
        raise SystemExit(f'插件名称格式不正确: {config["name"]}')
    if not re.fullmatch(r'\d+\.\d+\.\d+', config['version']):
        raise SystemExit(f'版本号格式不正确: {config["version"]}')
    return config


def read_changelog_section(version: str, root: Path) -> str | None:
    """读取 CHANGELOG.md 中当前版本的正文（与 CLI changelog.js 行为一致）。"""
    changelog = root / 'CHANGELOG.md'
    if not changelog.exists():
        return None
    lines = changelog.read_text(encoding='utf-8').splitlines()
    start, level = -1, 0
    pattern = re.compile(rf'(^|[^\d])v?\[?{re.escape(version)}\]?(?![\d])', re.I)
    for i, line in enumerate(lines):
        m = re.match(r'^(#{1,6})\s+', line)
        if m and pattern.search(line[m.end(1):].strip()):
            start, level = i, len(m.group(1))
            break
    if start < 0:
        return None
    end = len(lines)
    for j in range(start + 1, len(lines)):
        m = re.match(r'^(#{1,6})\s+', lines[j])
        if m and len(m.group(1)) <= level:
            end = j
            break
    body = '\n'.join(lines[start + 1:end]).strip()
    return body or None


def collect_files(root: Path) -> list[tuple[str, bytes]]:
    """按 CLI copyPluginFiles 语义收集文件（另排除本地测试产物）。"""
    files: list[tuple[str, bytes]] = []
    for path in sorted(root.rglob('*')):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        if any(part in IGNORE_DIRS for part in rel.parts):
            continue
        if any(p.search(path.name) for p in IGNORE_FILE_PATTERNS):
            continue
        files.append((rel.as_posix(), path.read_bytes()))
    return files


def commit_subjects(root: Path) -> list[str]:
    """本地全部 commit subjects（无 ztools-last-publish 标签时的 CLI 行为）。"""
    import subprocess
    result = subprocess.run(
        ['git', 'log', '--reverse', '--pretty=format:%s'],
        cwd=root, capture_output=True, text=True, check=True,
    )
    return [s.strip() for s in result.stdout.splitlines() if s.strip()]


def build_pr_body(config: dict, display_name: str, is_existing: bool,
                  changelog: str | None, subjects: list[str], root: Path) -> str:
    """复刻 CLI renderPRBody。"""
    action = '更新' if is_existing else '新增'
    if changelog:
        changelog_block = changelog
    elif subjects:
        changelog_block = '- ' + '\n- '.join(subjects)
    else:
        changelog_block = '<!-- 简要描述本次新增 / 更新内容 -->'
    # docs/screenshot-*.png 存在时嵌入 PR 正文（分支 raw 链接可在 GitHub 直接渲染）
    branch = f'plugin/{config["name"]}'
    shots = sorted((root / 'docs').glob('screenshot-*.png')) \
        if (root / 'docs').exists() else []
    if shots:
        cells = ' | '.join(
            f'![{s.stem}](https://raw.githubusercontent.com/{FORK}/{branch}/'
            f'plugins/{config["name"]}/{s.relative_to(root).as_posix()})'
            for s in shots)
        screenshot_block = f'| {cells} |'
    else:
        screenshot_block = '<!-- 如果是新插件或包含界面变化，请附 1-2 张截图或 GIF -->'
    return f'''## 插件信息

- **名称**: {display_name}
- **插件ID**: {config['name']}
- **版本**: {config['version']}
- **CLI版本**: {CLI_VERSION}
- **描述**: {config.get('description') or 'N/A'}
- **作者**: {config.get('author') or 'N/A'}
- **类型**: {action}

## 本次变更

{changelog_block}

## 截图 / 演示

{screenshot_block}

## 自检清单

- [x] plugin.json 的 name / title / version / description / author 字段均已检查
- [x] 已移除调试日志、未使用文件、敏感信息（.env、token、密钥等）
- [x] 本次 PR 的 diff 仅涉及 `plugins/{config['name']}/` 目录
- [x] 已在本地 ZTools 客户端实际加载并测试过此插件，主要功能正常
- [x] 同意以仓库声明的开源协议发布此插件

---
*此 PR 由 ztools-plugin-cli 自动管理：每次 `ztools publish` 基于最新主仓库重建发布分支；打开的 PR 链接保持不变。*
'''


def main() -> None:
    global TOKEN
    TOKEN = load_token()
    root = Path(__file__).resolve().parent.parent
    plugin_json_path = root / 'src-ztools' / 'plugin.json'
    config = validate_plugin(plugin_json_path)
    display_name = config['title'] or config['name']
    name = config['name']
    version = config['version']
    print(f'✓ 插件: {display_name} ({name}) v{version}')

    # 1. fork 的 main 作为分支基点（fork 刚从 upstream 创建，sha 一致）
    fork_main = api('GET', f'/repos/{FORK}/commits/main')
    base_sha = fork_main['sha']
    print(f'✓ fork main 基点: {base_sha[:10]}')

    # 2. 判定 Add / Update
    try:
        api('GET', f'/repos/{UPSTREAM}/contents/plugins/{name}')
        is_existing = True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            is_existing = False
        else:
            raise
    print(f'✓ 上游状态: {"已存在 → Update" if is_existing else "未发布 → Add"}')

    # 3. 收集并上传 blobs
    files = collect_files(root)
    print(f'✓ 待提交文件 {len(files)} 个')
    entries = []
    for rel, content in files:
        blob = api('POST', f'/repos/{FORK}/git/blobs', {
            'content': base64.b64encode(content).decode(),
            'encoding': 'base64',
        })
        entries.append({
            'path': f'plugins/{name}/{rel}',
            'mode': '100644',
            'type': 'blob',
            'sha': blob['sha'],
        })
    print('✓ blobs 上传完成')

    # 4. tree → commit
    # 4. tree → commit（base_tree = fork main 的树，确保仅增量替换插件目录）
    fork_main_tree = fork_main['commit']['tree']['sha']
    tree = api('POST', f'/repos/{FORK}/git/trees', {
        'base_tree': fork_main_tree,
        'tree': entries,
    })
    subjects = commit_subjects(root)
    now = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    action = 'Update' if is_existing else 'Add'
    commit_title = f'{action} plugin {display_name} v{version}'
    identity = {'name': config.get('author') or 'iniak',
                'email': 'iniak@users.noreply.github.com'}
    payload = {
        'message': commit_title,
        'tree': tree['sha'],
        'parents': [base_sha],
        'author': {**identity, 'date': now},
        'committer': {**identity, 'date': now},
    }
    if len(subjects) >= 2:
        payload['message'] += '\n\n' + '\n'.join('- ' + s for s in subjects)
    commit = api('POST', f'/repos/{FORK}/git/commits', payload)
    print(f'✓ 已生成 commit: {commit_title} ({commit["sha"][:10]})')

    # 5. 创建/更新分支
    branch = f'plugin/{name}'
    try:
        api('POST', f'/repos/{FORK}/git/refs',
            {'ref': f'refs/heads/{branch}', 'sha': commit['sha']})
        print(f'✓ 已创建分支: {branch}')
    except Exception as e:  # noqa: BLE001 — 422 包装为 RuntimeError
        if 'already exists' in str(e):
            api('PATCH', f'/repos/{FORK}/git/refs/heads/{branch}',
                {'sha': commit['sha'], 'force': True})
            print(f'✓ 已强制更新分支: {branch}')
        else:
            raise

    # 6. 创建/更新草稿 PR
    changelog = read_changelog_section(version, root)
    pr_title = f'{action} plugin {display_name} v{version}'
    pr_body = build_pr_body(config, display_name, is_existing, changelog, subjects, root)
    head = f'iniak:{branch}'
    existing_prs = api('GET',
                       f'/repos/{UPSTREAM}/pulls?head={head}&state=open&per_page=1')
    if existing_prs:
        pr = existing_prs[0]
        api('PATCH', f'/repos/{UPSTREAM}/pulls/{pr["number"]}',
            {'title': pr_title, 'body': pr_body})
        print(f'✓ PR 已存在，已更新标题与描述: #{pr["number"]}')
    else:
        pr = api('POST', f'/repos/{UPSTREAM}/pulls', {
            'title': pr_title, 'head': head, 'base': 'main',
            'body': pr_body, 'draft': True,
        })
        print(f'✓ Pull Request 创建成功（draft）: #{pr["number"]}')

    # 7. 本地标签（对齐 CLI 行为，供 pull-contributions 使用）
    import subprocess
    subprocess.run(['git', 'tag', '-f', 'ztools-last-publish'],
                   cwd=root, capture_output=True, check=False)

    print()
    print('=' * 60)
    print(f'✨ 插件发布成功!')
    print('=' * 60)
    print(f'📦 插件: {display_name}')
    print(f'🔗 Pull Request: {pr["html_url"]}')
    print(f'#️⃣  PR编号: #{pr["number"]}')
    print()
    print('💡 下一步（CLI 无法自动完成的 3 项）:')
    print('  📸 在 PR 页面上传截图 / 演示 GIF')
    print('  ✅ 核对自检清单')
    print('  🚦 把 PR 从 Draft 切到 "Ready for review"')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:  # noqa: BLE001
        print(f'❌ 发布失败: {error}', file=sys.stderr)
        sys.exit(1)

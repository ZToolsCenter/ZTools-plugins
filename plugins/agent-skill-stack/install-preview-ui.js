'use strict';

(() => {
  const number = new Intl.NumberFormat('zh-CN');
  const rounded = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

  async function read(preview, names, targets) {
    if (typeof window.preloadAPI?.estimateInstallFromPreview !== 'function') {
      throw new Error('无法读取安装预览，请重新打开 SkillStack。');
    }
    return window.preloadAPI.estimateInstallFromPreview(preview, names, targets);
  }

  function countText(plan) {
    const bytes = plan.totalBytes;
    const size = bytes >= 1024 ** 3 ? `约 ${rounded.format(bytes / 1024 ** 3)} GB`
      : bytes >= 1024 ** 2 ? `约 ${rounded.format(bytes / 1024 ** 2)} MB`
        : bytes >= 1024 ? `约 ${rounded.format(bytes / 1024)} KB` : `${number.format(bytes)} 字节`;
    return `${number.format(plan.skillCount)} 个 Skill · ${number.format(plan.fileCount)} 个文件 · ${size}`;
  }

  function summary(plan, selectedCount) {
    if (!selectedCount) return '选择 Skill 后将显示文件数量和大小。';
    if (!plan) return '正在计算安装预览…';
    if (plan.error) return `无法生成安装预览：${plan.error}`;
    const sizeLabel = plan.source === 'github-tree' ? 'GitHub 目录估算' : '已下载内容';
    const backups = plan.destinations.filter(item => item.willBackup).length;
    const targets = plan.destinations.length ? ` · ${number.format(plan.destinations.length)} 项安装位置` : ' · 未选择安装目标';
    return `${sizeLabel}：${countText(plan)}${targets}${backups ? ` · ${number.format(backups)} 项将备份后覆盖` : ''}`;
  }

  async function confirm(preview, names, targets) {
    const plan = await read(preview, names, targets);
    if (!plan.destinations.length) return false;
    const download = plan.source === 'github-tree';
    const overwrite = plan.destinations.some(item => item.willBackup);
    const description = download
      ? '数量和大小根据 GitHub 目录元数据估算（未计算网络传输开销）；确认后才下载所选 Skill 的文件。'
      : '数量和大小根据已下载的文件估算；确认后才写入以下目标。';
    const approved = await window.skillStackFeedback.confirmAction({
      title: download ? '确认下载并安装？' : '确认安装？',
      message: description + (overwrite ? ' 已有目录会被覆盖，旧目录将保留为同一父目录下的备份。' : ''),
      details: [{ label: download ? '下载估算' : '文件估算', value: countText(plan) },
        ...plan.destinations.map(({ skillName, label, destination, willBackup }) => ({
          label: `${skillName} · ${label}`,
          value: `${destination}${willBackup ? '（备份后覆盖）' : ''}`
        }))],
      confirmLabel: download ? '下载并安装' : '开始安装',
      danger: overwrite
    });
    return approved ? plan : false;
  }

  window.skillStackInstallPreview = Object.freeze({ read, summary, confirm });
})();

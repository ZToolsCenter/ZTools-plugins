# OSS 网盘

在 ZTools 中将本地文件上传到 S3 兼容对象存储，复制对象路径、公开直链或有效期一小时的临时链接。

## 截图

### 上传队列

![OSS 网盘上传队列和上传完成后的链接操作](assets/screenshots/upload.png)

### 存储设置

![OSS 网盘存储设置，包含复制配置和从剪贴板导入按钮](assets/screenshots/settings.png)

## 使用

1. 搜索「OSS 网盘」或「上传文件」，在「设置」中填写连接名称、Bucket、Endpoint、Region 和访问密钥。
2. 自建 S3 服务可按需启用 Path-style。阿里云 OSS 使用虚拟主机式地址。高级设置中的公开访问域名应指向同一个 Bucket。
3. 拖入文件、点击「选择文件」，或在 ZTools 匹配文件后选择「上传到 OSS 网盘」。确认上传目标后开始上传。
4. 在上传队列或历史中复制链接。公开直链依赖域名的读取权限，私有对象使用临时链接。

在「设置」选中已保存的连接，点击「复制配置」，在另一台电脑复制这段文本后点击「从剪贴板导入」。配置包含访问密钥。导入会保存为本机连接，重复导入会选中已有的相同配置。

默认使用日期路径和带唯一标识的文件名。历史保留最近 200 个上传成功的对象。等待或运行中的上传会在离开插件时取消，当前会话可重试。

凭据在 preload 中加密保存。宿主提供系统安全存储时优先使用，否则使用插件数据目录内的本机密钥加密，配置页只显示保存状态。

## 开发与测试

```sh
npm ci
npm run build
```

生产页面位于 `src-ztools/dist`，完整插件根目录为 `src-ztools`。AWS SDK for JavaScript v3 作为可读的 preload 生产依赖安装。

真实 ZTools E2E 使用隔离数据目录和本地 MinIO。将当前运行宿主的绝对可执行文件路径传给 `ZTOOLS_E2E_EXECUTABLE_PATH`。如 MinIO 不在 PATH 中，将其可执行文件路径传给 `ZTOOLS_E2E_MINIO_PATH`，再运行 `npm run test:e2e`。

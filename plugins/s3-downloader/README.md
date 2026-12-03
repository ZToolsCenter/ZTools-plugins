# S3 下载

管理 S3 凭证与桶，下载时只需要选择凭证、桶并填写 object key。

![S3 下载](./screenshot.png)

## 功能

- 凭证管理：Endpoint、Region、Access Key、Secret Key、Session Token、匿名桶、Path Style
- 桶管理：常用 bucket 和可选 object key 前缀
- 下载时只需选择凭证和桶，填写 object key
- 大文件流式下载、进度、速度、取消
- 重名文件自动追加序号
- 下载完成后打开所在文件夹
- 最近下载记录

## 使用

1. 在 ZTools 输入 `S3管理`
2. 添加凭证和桶
3. 输入 `S3下载`
4. 选择凭证和桶，填写 object key，点击下载

桶配置里的前缀会自动拼到 object key 前面。例如前缀是 `docs`，输入 `report.pdf`，实际下载 `docs/report.pdf`。

## 支持平台

- macOS Apple Silicon（arm64）
- macOS Intel（x64）
- Windows x64
- Linux x64

插件使用独立的 S3-only Node 多平台原生包，安装包约 9.5 MB，包含上述四个平台二进制。

## 凭证安全

凭证保存在 ZTools 的本地插件数据库中，当前版本未加密。请不要在共用电脑上保存生产密钥。

## 源码

https://github.com/fagao-ai/ztools-s3-downloader

原生下载包：https://github.com/fagao-ai/opendal-s3

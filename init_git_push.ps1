Set-Location "D:\Library\Documents\Coding\ztools-plugin"
Write-Host "=== 1. 初始化 Git 仓库 ==="
git init
Write-Host "=== 2. 添加所有文件 ==="
git add .
Write-Host "=== 3. 提交更改 ==="
git commit -m "Initial commit: ztools-plugin"
Write-Host "=== 4. 添加 Gitee 远程仓库 ==="
git remote add origin https://gitee.com/crissqiang/ztools-plugin.git
Write-Host "=== 5. 推送到 Gitee ==="
git push -u origin master
Write-Host "=== 完成 ==="

@echo off
cd /d "D:\Library\Documents\Coding\ztools-plugin"
echo === 1. 初始化 Git 仓库 ===
git init
echo === 2. 添加所有文件 ===
git add .
echo === 3. 提交更改 ===
git commit -m "Initial commit: ztools-plugin"
echo === 4. 添加 Gitee 远程仓库 ===
git remote add origin https://gitee.com/crissqiang/ztools-plugin.git
echo === 5. 推送到 Gitee ===
git push -u origin master
echo === 完成 ===
pause

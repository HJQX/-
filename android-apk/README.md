# ExamFlow 安卓 APK 打包说明（云端免安装环境）

本目录是一个零 Node/Capacitor 依赖的轻量原生 Android WebView 工程，直接内置 `assets/index.html`（离线版全部 81 道《高等数学》真题、15 张公式卡、手写草稿板和进度存储）。

## 3 步获取 `ExamFlow.apk`

1. 在 GitHub 上新建一个仓库（公开或私有都可以），例如 `examflow-app`。
2. 把整个 `exam-review-app` 项目文件夹推送（或网页上传）到该仓库的 `main` 分支（确保保留隐藏目录 `.github/workflows/build-apk.yml`）。
3. 打开 GitHub 仓库的 **Actions** 标签页，等待 **`Build ExamFlow APK`** 运行完成（约 2 分钟），点进去下载底部的 **`ExamFlow-APK`** 压缩包，解压得到 `ExamFlow.apk` 传到手机直接安装即可！

## 后续更新其他科目

以后把新科目资料合并进 `data/seed_gaoshu.json` 或在手机 APK 里直接点 **「导入与备份 → 批量导入新科目 / 题库包」** 导入 `.json` 文件（**无需重新打包 APK，且保留全部刷题进度和错题！**）。

# ADB Fast Tools (Web UI)

一个基于 `React + Express + ADB` 的本地 Web 工具，用于可视化管理 Android 设备并执行常见 ADB 操作。

## 功能概览

- 设备管理：设备列表、连接、断开、重启、属性查询
- 文件传输：`pull / push`、设备路径浏览
- 应用操作：安装、卸载、清数据、启动、查看当前 Activity
- 调试能力：`logcat`、实时日志流、性能信息
- 实用工具：截图、录屏、按键、文本输入
- 屏幕镜像：实时画面 + 点击/滑动/长按控制
- Monkey 测试：参数配置与执行

## 环境要求

- Node.js 18+
- Android Platform Tools（`adb` 命令可用）
- 已开启 USB 调试或可用的 ADB 无线连接设备

## 本地运行

1. 安装依赖

```bash
npm install
```

2. 启动开发服务

```bash
npm run dev
```

3. 浏览器访问

```text
http://localhost:3000
```

## 常用脚本

- `npm run dev`：启动前后端一体开发服务
- `npm run build`：构建前端
- `npm run preview`：预览前端构建产物
- `npm run clean`：清理 `dist` 目录
- `npm run lint`：TypeScript 类型检查
- `npm run panel:dev`：以桌面面板（Electron）方式启动
- `npm run build:server`：构建面板模式所需后端产物
- `npm run panel:build`：打包 Windows 安装程序（Electron Builder）

## 项目结构（核心）

```text
server.ts                      # 服务入口
src/server/adbShellManager.ts # ADB 执行/快速输入队列
src/server/routes/            # 后端路由拆分
src/App.tsx                   # 页面主容器
src/components/tabs.tsx       # 主要业务组件
src/components/browsers.tsx   # 弹窗浏览组件
src/components/ui/controls.tsx# 基础 UI 控件
src/services/adbApi.ts        # 前端 API 服务层
src/hooks/                    # 业务 hooks（投屏、输入）
src/types/                    # 共享类型
src/constants/                # 共享常量
```

## Windows 一键启动

- 双击 `ADBFastTools.bat`
- 会检查 Node.js、npm、adb 和依赖，然后以 Electron 桌面窗口方式启动
- 启动完成后命令行窗口会自动退出，应用窗口继续运行

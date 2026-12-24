# 0006　桌面统一启动，本地执行随应用结束

[索引](README.md) · 采用，依据为项目负责人明确的启动要求与[桌面架构](../architecture.md)。

**问题**　用户想打开一个桌面应用开始工作。让用户额外启动 Tools、Loop 或数据库服务，会引入启动顺序、端口和退出后的任务归属问题。

**选择与代价**　在工程目录执行 `npm run haharness`。Electron 主进程装配能力，管理 SQLite、密钥、网络请求和执行生命周期。渲染进程经受限桥请求操作。Tools 和 Loop 在应用内运行。关闭应用后停止工作，未完成的任务不会自行恢复。DeepSeek 推理仍需要联网并可能付费。

**验证与重评**　检查[主进程](../../apps/chat/src/desktop/main.ts)、[预加载桥](../../apps/chat/src/desktop/preload.cts)和[桌面测试](../../apps/chat/test/desktop.mjs)。只在产品明确要求退出后继续执行或跨设备协同时重新评估进程边界，同时解决授权、状态恢复和停止方式。

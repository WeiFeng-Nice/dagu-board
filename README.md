# Dagu Board（Dagu 任务看板）

在 Mira 桌面端内直接查看与管理本机 [Dagu](https://github.com/dagu-org/dagu) 定时工作流，无需反复切去浏览器即可掌握任务状态、暂停/启用调度、手动试跑与排查日志。

## 主要功能

- **右边栏实时状态徽标**：固定到右边栏后显示当前启用/总任务数（如 `12/15`）或离线提示，悬停查看运行中任务概览。
- **实时运行动态**：面板打开时每 15 秒通过本机接口自动刷新，置顶展示正在运行的任务（含已运行时长），下方展示最近完成或失败的任务记录。
- **按分组自动整理任务**：自动读取每个 DAG 的 `group`、`labels`、调度周期（支持将常见 5 段 Cron 翻译为易读中文）、最近运行结果与下次执行时间。
- **常用运维操作**：支持带二次确认的暂停/启用调度、手动立即触发运行、查看每一步的 `stdout`/`stderr` 与总日志，以及离线时一键启动本机 `dagu start-all`。

## 运行环境与环境变量

- 支持 Windows / macOS / Linux 桌面端本机运行，需要本机已安装 Node.js 与 Dagu。
- 可选环境变量：
  - `DAGU_URL`：本机 Dagu Web/API 地址，默认 `http://127.0.0.1:8080`（仅允许 `127.0.0.1` / `localhost` 回环地址）。
  - `DAGU_BIN`：指定 `dagu` 可执行文件路径（未设置时自动探测 `~/.local/bin/dagu(.exe)` 或 `PATH` 中的 `dagu`）。
  - `DAGU_LOG_DIR`：通过「一键启动 Dagu」启动时存放标准输出/错误日志的目录，默认使用系统临时目录下的 `dagu-board-logs`。

## 权限与安全说明

本插件声明了 `host:service` 权限，用于在本地按需启动 MCP 服务 `dagu-bridge`（`bridge.cjs`），暴露 5 个工具：

- `overview`（只读，`writes: false`）：请求本机 Dagu HTTP API（`/api/v1/health`、`/api/v1/dags`、`/api/v1/dag-runs`）获取任务列表与运行动态。
- `logs`（只读，`writes: false`）：请求本机 Dagu HTTP API 读取指定任务最近一次运行的步骤日志与总日志。
- `set_suspended`（写入，`writes: true`）：调用本机 Dagu HTTP API 暂停或恢复单条 DAG 调度。
- `start_dag`（写入，`writes: true`）：调用本机 Dagu HTTP API 立即手动触发一次 DAG 运行。
- `start_service`（写入，`writes: true`）：当本机 Dagu 离线时，启动用户本机已安装的 `dagu start-all`。

**为什么需要 `host:service`**：插件沙箱无法直接访问本机回环端口上的 Dagu API 或拉起本机 `dagu` 进程，必须通过本地服务桥接。插件仅连接本机回环地址，不向外网发送数据，也不读取任何外部密钥或凭据。

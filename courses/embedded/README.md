# L-UP Embedded 2.0 课程包

本目录中的每个课程 `.json` 文件都是一门可单独导入 L-UP 的课程；`routes.json` 是可在“学习路线”页面直接导入的推荐路线包。正式个人库首次初始化时会自动加入这四条路线。

## 误删后的恢复

网页中的删除只会删除个人 SQLite 学习库中的课程版本，不会删除本目录文件。需要恢复某门课时，在「课程库 → 导入课程」选择对应的 `.json` 文件；需要恢复路线时，在「学习路线 → 导入路线」选择 `routes.json`。重新导入不会恢复原来的学习进度，跨电脑续学请另外导入学习记录包。

## 课程清单

| 文件 | 课程 | 说明 |
| --- | --- | --- |
| `c00-programming-and-c-toolchain.json` | 编程与 C 开发环境入门 | 零基础入口 |
| `c01-c-language-basics.json` | C 语言基础 | C 语法和小程序 |
| `c-02-core.json` | C 语言核心 | 指针、内存、数据结构 |
| `c-03-engineering.json` | C 工程实践 | 编译、链接、CMake、GDB、测试 |
| `c-04-embedded.json` | 嵌入式 C | MCU 编程方法 |
| `c-05-reliable.json` | 可靠 C | 未定义行为、安全和可移植性 |
| `cpp-01-modern.json` | C++ 基础与现代 C++ | C++ 语法、对象、RAII、STL |
| `cpp-02-embedded.json` | 嵌入式 C++ 工程实践 | 固定容量、驱动封装和混合工程 |
| `e00-computer-and-digital-basics.json` | 计算机与数字系统基础 | 二进制、内存、寄存器和总线 |
| `e01-cortex-m-startup.json` | Cortex-M MCU 底层原理与启动流程 | 启动文件、向量表、中断 |
| `e-02-peripherals-drivers.json` | 嵌入式外设与驱动基础 | GPIO、定时器、UART、SPI、I2C、DMA |
| `e-03-protocols.json` | 嵌入式通信协议与数据解析 | Modbus、CAN、TCP/UDP、MQTT |
| `e-04-rtos.json` | 实时系统与 FreeRTOS | 任务、队列、锁、通知和故障 |
| `e-05-debugging.json` | 嵌入式调试与故障排查 | GDB、HardFault、时序和回归 |
| `e-06-build-quality.json` | 嵌入式工程构建与质量实践 | CMake、交叉编译、链接脚本、CI |
| `e-07-network-iot.json` | 嵌入式网络与物联网基础 | IP、TLS、MQTT、离线恢复 |
| `e-08-comprehensive.json` | 嵌入式综合实战与架构设计 | 需求、架构、协议、RTOS、测试 |
| `linux-00-foundation.json` | Linux 系统基础 | Shell、权限、进程、构建工具 |
| `linux-01-system-programming.json` | Linux 系统编程 | 文件描述符、进程、线程、Socket、串口 |
| `linux-02-embedded-apps-drivers.json` | 嵌入式 Linux 应用与驱动基础 | 设备模型、platform driver、字符设备 |
| `embedded-linux-porting.json` | 嵌入式 Linux 系统移植 | Bootloader、内核、设备树、根文件系统、Buildroot、Yocto、镜像和排障 |
| `routes.json` | 推荐学习路线包 | 嵌入式软件、嵌入式 Linux、协议与应用、C++ 工程四条路线 |

## 推荐路线

### 嵌入式软件主线

`C00 → C01 → C02 → C03 → E00 → C04 → E01 → E02 → E03 → E04 → E05 → E06 → E08`

### 嵌入式 Linux 主线

`C00 → C01 → C02 → C03 → E00 → Linux00 → Linux01 → EmbeddedLinux02 → EmbeddedLinuxPorting → E06 → E08`

### 协议与应用主线

`C01 → C02 → C04 → E02 → E03 → E07 → Linux01 → E08`

### C++ 分支

`C01 → C02 → C03 → CPP01 → CPP02 → E06`

路线只是建议。每门课都可以单独导入、单独学习；路线包可在学习路线页面导入或导出。

## 内容边界

- 课程默认以通用软件模型和模拟实验为主，不绑定具体开发板。
- 真实芯片寄存器、板卡烧录、JTAG/SWD、厂商 SDK 和厂商 IDE 暂不属于 2.0 主线，放到 2.1。
- Linux 系统移植课程包含镜像制作、设备树、根文件系统、BusyBox、init、ext4、SquashFS、UBI/UBIFS、Buildroot、Yocto 和启动排障。
- 当前导入格式不支持顶层来源字段，因此课程正文中的“参考资料与版本核对”章节用于提醒学习者以目标平台官方文档为准。

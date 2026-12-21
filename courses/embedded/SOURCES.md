# 课程资料依据

课程正文是在整理官方文档和工程实践后编写的，不是运行时联网生成。由于当前 L-UP 课程格式不接受顶层来源字段，这份文件记录本批课程的资料来源类别；Linux 系统移植课中也有一节“参考资料与版本核对”。

## 语言与工具

- ISO C 标准摘要与 GCC C language dialect 文档：C17 基线、C23 变化、对象和实现边界。
- cppreference C/C++ language 与 standard library：声明、对象生命周期、指针、类、模板、RAII、容器和并发。
- GNU GDB 手册：断点、单步、栈帧、变量、内存和远程调试。
- CMake 官方教程：target、库、依赖、测试、安装和打包。
- GCC、GNU Binutils、GNU Make 官方文档：编译、汇编、链接、ELF 和诊断。
- MISRA C 与 CERT C：规则、偏差和安全审查思路，不把课程内容宣称为认证。

## Cortex-M、RTOS 与协议

- Arm CMSIS-Core 与 Cortex-M 官方文档：NVIC、SysTick、SCB、MPU、启动和异常模型。
- FreeRTOS 官方文档与用户指南：任务、队列、信号量、互斥锁、通知、事件组、软件定时器和内存管理。
- Modbus 官方规范：RTU/TCP 应用层、功能码和请求响应。
- CAN in Automation 资料：CAN 仲裁、帧和错误概念。
- OASIS MQTT 5.0 标准：发布订阅、QoS、保活和断线行为。

## Linux 与系统移植

- Linux 内核官方文档：设备树、设备模型、I2C、SPI、SocketCAN、MTD、UBI/UBIFS、SquashFS 和驱动接口。
- Linux man-pages 与 POSIX 接口：Shell、文件描述符、进程、线程、IPC、Socket、epoll、termios、ioctl 和 mmap。
- U-Boot 官方文档：启动链、环境变量、bootflow、extlinux 和板级移植。
- BusyBox 官方文档：配置、编译、安装和 applet。
- Buildroot 官方手册：工具链、系统配置、BusyBox、overlay、post-build、镜像和 legal-info。
- Yocto Project 与 BitBake 官方文档：层、配方、MACHINE、镜像、内核配置和可复现构建。
- GNU GCC、Binutils、CMake 和目标芯片/存储器厂商官方资料：交叉工具链、链接、启动介质、DDR、时钟、电源和外设寄存器。

## 使用说明

资料版本会变化。学习者遇到命令、配置项、设备树属性或镜像工具行为不一致时，应以目标平台锁定版本的官方文档为准，并把版本写入自己的项目记录。

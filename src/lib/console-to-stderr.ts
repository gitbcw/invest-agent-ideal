/**
 * 把 console.log 改道到 stderr，供以 stdio 承载 JSON-RPC 的进程在加载共享代码之前引入。
 * 共享的服务代码会经应用日志调用 console.log（例如 reviews.save 之后），而这类进程的
 * stdout 属于协议通道，混入诊断输出会破坏 JSON-RPC 帧。
 */
console.log = (...args: unknown[]) => console.error(...args);

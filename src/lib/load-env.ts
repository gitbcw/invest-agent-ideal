import { config } from "dotenv";

// 测试进程保持封闭：泄入的真实网关与 MCP 连接会让断言漂移，或让测试进程挂住不退出。
if (process.env.NODE_ENV !== "test") {
  config();
}

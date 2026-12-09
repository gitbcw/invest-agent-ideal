/**
 * 模拟连接器的扩展命令：按命令族一个文件，各自导出一张“命令名 → 处理函数”的表，在 index.ts 汇总。
 * 处理函数只管数据：返回成功的数据或一个错误，收发信封由连接器负责。
 *
 * 写夹具的口径：形状以 src/lib/protocol/types.ts 的类型为准，内容以“页面能展示出有数据、空数据、
 * 出错三种样子”为准。模拟只占“真实运行时不可用”这一层边界，不得绕过页面自己的渲染与校验。
 */
import type { PortalErrorCode } from "@/lib/protocol";

export type MockCommandResult =
  | { ok: true; data: unknown }
  | { ok: false; code: PortalErrorCode; message: string; retryable?: boolean };

export type MockCommandContext = {
  /** 写进连接器日志，便于排查。 */
  log: (message: string) => void;
};

export type MockCommand = (payload: unknown, ctx: MockCommandContext) => MockCommandResult | Promise<MockCommandResult>;

export type MockCommandTable = Record<string, MockCommand>;

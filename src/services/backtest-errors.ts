/** 完整策略回测与操盘记录的业务错误：code 固定，供工具层原样返回给模型。 */
export class BacktestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** 结构化补充（如 QSSE 返回的错误体），供排查；不含敏感信息。 */
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "BacktestError";
  }
}

export function isBacktestError(error: unknown): error is BacktestError {
  return error instanceof BacktestError;
}

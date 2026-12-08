const REQUEST_TIMEOUT_MS = 15_000;

/**
 * 请求超时包装：到时以“{label}请求超时”拒绝；请求先完成（成功或失败）则原样传递。
 * label 写请求的中文名（如“回测记录”），留空时提示语就是“请求超时”。
 */
export function withTimeout<T>(promise: Promise<T>, label = ""): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${label}请求超时`)), REQUEST_TIMEOUT_MS);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (cause) => { window.clearTimeout(timer); reject(cause); },
    );
  });
}

import { verifyPassword } from "./passwords";

export type PasswordCompare = (plain: string, hash: string) => Promise<boolean>;

// 10 轮 bcrypt，与 hashPassword 同代价；明文随机，任何输入都不会匹配。
export const UNKNOWN_USER_PASSWORD_HASH = "$2a$10$RVYRMpgqF4EnVl7QejIai.e.xHXFSqBnXyz5Hp9Dkk2vMHityVqha";

export type LoginPasswordFailure = "user_not_found" | "password_mismatch";

export interface LoginPasswordVerdict {
  ok: boolean;
  failure: LoginPasswordFailure | null;
}

/**
 * 账号不存在与密码错误必须执行同一次数的哈希比较，否则响应耗时差可用于枚举账号。
 * 无论账号是否存在，恰好调用一次 compare。
 */
export async function verifyLoginPassword(
  user: { passwordHash: string } | null,
  password: string,
  compare: PasswordCompare = verifyPassword,
): Promise<LoginPasswordVerdict> {
  if (!user) {
    await compare(password, UNKNOWN_USER_PASSWORD_HASH);
    return { ok: false, failure: "user_not_found" };
  }
  const ok = await compare(password, user.passwordHash);
  return { ok, failure: ok ? null : "password_mismatch" };
}

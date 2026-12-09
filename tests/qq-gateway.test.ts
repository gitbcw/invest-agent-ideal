import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { QqGatewayManager } from "../src/channels/qq-gateway.js";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-qq-gateway-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "gateway.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.QQ_BOT_BINDING_DIR = path.join(root, "qq-binding");
for (const name of ["QQ_BOT_APP_ID", "QQ_BOT_APP_SECRET", "QQ_BOT_CREDENTIALS_PATH", "QQ_BOT_STATE_PATH", "QQ_BOT_USER_OPENID", "QQ_BOT_USER_OPENID_MAP"]) {
  delete process.env[name];
}

const bindingDir = process.env.QQ_BOT_BINDING_DIR;
mkdirSync(bindingDir, { recursive: true });

const BINDING = {
  userId: "111",
  appId: "app-1",
  appSecret: "sec-1",
  userOpenid: "openid-1",
  boundAt: "2026-12-03T02:16:49.786Z",
};

function writeBindingFile() {
  writeFileSync(path.join(bindingDir, "invest-agent-111.json"), JSON.stringify(BINDING), { encoding: "utf-8" });
}

function removeBindingFile() {
  rmSync(path.join(bindingDir, "invest-agent-111.json"), { force: true });
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  closed = false;
  sent: Array<Record<string, unknown>> = [];
  #listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(event: string, listener: (ev: unknown) => void): void {
    const list = this.#listeners.get(event) ?? [];
    list.push(listener);
    this.#listeners.set(event, list);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.#emit("close", { code, reason });
  }

  #emit(event: string, ev: unknown): void {
    for (const listener of this.#listeners.get(event) ?? []) listener(ev);
  }

  /** 测试驱动：模拟连接打开。 */
  simulateOpen(): void {
    this.readyState = 1;
    this.#emit("open", {});
  }

  /** 测试驱动：模拟服务端下发帧。 */
  serverSend(frame: unknown): void {
    this.#emit("message", { data: JSON.stringify(frame) });
  }
}

/**
 * 替身只实现网关用到的四个成员（见 qq-gateway.ts 的 AnyWebSocket），按构造器的真实类型传入。
 * 类型引用在运行时被擦除，不会抢在环境变量之前加载模块。
 */
type GatewayDeps = NonNullable<ConstructorParameters<typeof QqGatewayManager>[0]>;
const fakeWebSocketCtor = FakeWebSocket as unknown as NonNullable<GatewayDeps["webSocketImpl"]>;

function fakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("bots.qq.com/app/getAppAccessToken")) {
      return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 7200 }), { status: 200 });
    }
    if (url.includes("api.sgroup.qq.com/gateway")) {
      return new Response(JSON.stringify({ url: "wss://fake-gateway" }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  }) as typeof fetch;
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

after(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  FakeWebSocket.instances = [];
});

test("refresh 为已绑定实例建连，IDENTIFY 订阅 C2C intents 并路由消息（含去重）", async () => {
  const { QqGatewayManager } = await import("../src/channels/qq-gateway.js");
  writeBindingFile();
  const received: Array<{ binding: { instanceId: string }; event: { id: string; content: string } }> = [];
  const manager = new QqGatewayManager({
    webSocketImpl: fakeWebSocketCtor,
    fetchImpl: fakeFetch(),
    onMessage: async (input) => {
      received.push({ binding: input.binding, event: input.event });
    },
  });

  try {
    await manager.refresh();
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]; assert.ok(ws, "refresh 应为已绑定实例建一条连接");
    assert.equal(ws.url, "wss://fake-gateway");

    ws.simulateOpen();
    ws.serverSend({ op: 10, d: { heartbeat_interval: 600_000 } });
    await waitFor(() => ws.sent.length >= 1);
    const identify = ws.sent[0] as { op: number; d: { token: string; intents: number } };
    assert.equal(identify.op, 2);
    assert.equal(identify.d.intents, 1 << 25);
    assert.equal(identify.d.token, "QQBot tok-1");

    ws.serverSend({ op: 0, t: "READY", s: 1, d: { user: { id: "bot-1", username: "cc" } } });
    ws.serverSend({
      op: 0, t: "C2C_MESSAGE_CREATE", s: 2,
      d: { id: "m-1", author: { id: "openid-1" }, content: "早报" },
    });
    await waitFor(() => received.length === 1);
    const forwarded = received[0]; assert.ok(forwarded);
    assert.equal(forwarded.binding.instanceId, "invest-agent-111");
    assert.equal(forwarded.event.id, "m-1");
    assert.equal(forwarded.event.content, "早报");

    // 平台重推同一 msg_id：去重后不再转发。
    ws.serverSend({
      op: 0, t: "C2C_MESSAGE_CREATE", s: 3,
      d: { id: "m-1", author: { id: "openid-1" }, content: "早报" },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.length, 1);
  } finally {
    manager.stop();
  }
});

test("绑定删除后 refresh 下线连接，stop 收尾全部连接", async () => {
  const { QqGatewayManager } = await import("../src/channels/qq-gateway.js");
  writeBindingFile();
  const manager = new QqGatewayManager({
    webSocketImpl: fakeWebSocketCtor,
    fetchImpl: fakeFetch(),
    onMessage: async () => {},
  });

  try {
    await manager.refresh();
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]; assert.ok(ws, "refresh 应为已绑定实例建一条连接");
    ws.simulateOpen();
    ws.serverSend({ op: 10, d: { heartbeat_interval: 600_000 } });

    removeBindingFile();
    await manager.refresh();
    await waitFor(() => ws.closed);
  } finally {
    manager.stop();
  }
});

test("服务端下发字面量 null 的帧时丢弃，不让监听器抛错", async () => {
  // JSON.parse("null") 不抛错，结果是 null；监听器若直接读它的字段会抛 TypeError，
  // 而事件监听器里的异常没有人接住，会让整个进程退出。
  const { QqGatewayManager } = await import("../src/channels/qq-gateway.js");
  writeBindingFile();
  const received: Array<{ event: { id: string } }> = [];
  const manager = new QqGatewayManager({
    webSocketImpl: fakeWebSocketCtor,
    fetchImpl: fakeFetch(),
    onMessage: async (input) => {
      received.push({ event: input.event });
    },
  });

  try {
    await manager.refresh();
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]; assert.ok(ws, "refresh 应为已绑定实例建一条连接");
    ws.simulateOpen();
    ws.serverSend({ op: 10, d: { heartbeat_interval: 600_000 } });

    assert.doesNotThrow(() => ws.serverSend(null));

    // 丢弃无效帧之后，连接照常工作。
    ws.serverSend({
      op: 0, t: "C2C_MESSAGE_CREATE", s: 2,
      d: { id: "m-after-null", author: { id: "openid-1" }, content: "空帧之后的消息" },
    });
    await waitFor(() => received.length === 1);
    assert.equal(received[0]?.event.id, "m-after-null");
  } finally {
    manager.stop();
    removeBindingFile();
  }
});

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { PROTOCOL_VERSION, TYPES } from "../src/portal/connector/protocol.js";

// 连接器从本机中继收帧。监听器里的异常落在无人接住的异步回调里，会让整个进程退出，
// 所以任何一帧——包括能解析成功但不是对象的 JSON（null、数字、字符串）——都要被接住。
const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-connector-frames-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "frames.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(root, ".sandbox-secret");
// 指定环境范围后，startPortalConnector 只为这一个范围建连。
process.env.PORTAL_USER_ID = `frames-user-${process.pid}`;
process.env.PORTAL_INSTANCE_ID = `frames-instance-${process.pid}`;
mkdirSync(process.env.WORKSPACE_ROOT, { recursive: true });

type Listener = (event: { data: unknown }) => void;

/** 中继替身：只实现连接器用到的方法，记录下发的帧与发出的回复。 */
class FakeRelaySocket {
  static instances: FakeRelaySocket[] = [];
  readyState = 1;
  sent: string[] = [];
  #listeners = new Map<string, Listener[]>();

  constructor(public url: string) {
    FakeRelaySocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    const list = this.#listeners.get(type) ?? [];
    list.push(listener);
    this.#listeners.set(type, list);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  /** 测试驱动：模拟中继下发一帧。 */
  receive(data: string) {
    for (const listener of this.#listeners.get("message") ?? []) listener({ data });
  }
}

// 连接器模块在加载时取全局 WebSocket 构造器，替身必须先就位；测试结束恢复原状。
const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
Object.defineProperty(globalThis, "WebSocket", { value: FakeRelaySocket, configurable: true, writable: true });

after(() => {
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  rmSync(root, { recursive: true, force: true });
});

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("中继下发非对象的 JSON 帧时回错误信封，不让监听器抛出无人接住的异常", async () => {
  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", recordUnhandled);
  const connector = (await import("../src/portal/connector.js")).startPortalConnector();

  try {
    const socket = FakeRelaySocket.instances[0];
    assert.ok(socket, "连接器应建立一条到中继的连接");

    for (const frame of ["null", "5", '"text"']) {
      socket.receive(frame);
      // 监听器把工作放进异步回调，异常要到下一轮事件循环才会冒出来。
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(unhandled, [], "任何一帧都不该留下无人接住的异常");

    const replies = socket.sent.map((raw) => JSON.parse(raw) as { requestId: string; ok: boolean; error?: { code: string } });
    assert.deepEqual(
      replies.map((reply) => [reply.ok, reply.requestId, reply.error?.code]),
      [[false, "parse-error", "INVALID_REQUEST"], [false, "parse-error", "INVALID_REQUEST"], [false, "parse-error", "INVALID_REQUEST"]],
    );

    // 丢掉无效帧之后，后续命令照常处理。
    socket.receive(JSON.stringify({
      protocolVersion: PROTOCOL_VERSION,
      requestId: "after-bad-frames",
      type: TYPES.CONVERSATION_LIST,
      sentAt: new Date().toISOString(),
      payload: {},
    }));
    await waitFor(() => socket.sent.some((raw) => raw.includes("after-bad-frames")));
    const after = socket.sent
      .map((raw) => JSON.parse(raw) as { requestId: string; ok: boolean })
      .find((reply) => reply.requestId === "after-bad-frames");
    assert.equal(after?.ok, true);
  } finally {
    process.off("unhandledRejection", recordUnhandled);
    connector.stop();
  }
});

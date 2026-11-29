import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AUTO_OPEN_MIN_VIEWPORT_WIDTH,
  canAutoOpen,
  createAutoOpenState,
  lastAutoOpenable,
  newlySettledAssistants,
  observeAutoOpenFrame,
  snapshotMessages,
  type AutoOpenDecision
} from "../src/components/chat/artifact-auto-open";
import type { ArtifactCardView, ChatMessageView } from "../src/components/chat/types";

const DESKTOP = 1440;
const PHONE = 390;
const CONVERSATION = "web_c1";

function user(messageId: string, status: ChatMessageView["status"] = "sent"): ChatMessageView {
  return { messageId, conversationId: CONVERSATION, role: "user", content: "问题", status, createdAt: "2026-11-29T01:00:00.000Z" };
}

function assistant(messageId: string, extra: Partial<ChatMessageView> = {}): ChatMessageView {
  return { messageId, conversationId: CONVERSATION, role: "assistant", content: "回答", status: "sent", createdAt: "2026-11-29T01:00:05.000Z", ...extra };
}

function artifact(
  artifactId: string,
  previewMode: ArtifactCardView["previewMode"],
  mimeType: string
): ArtifactCardView {
  return {
    artifactId,
    title: artifactId,
    fileName: artifactId,
    mimeType,
    sizeBytes: 10,
    kind: "document",
    previewMode,
    createdAt: "2026-11-29T01:00:05.000Z",
    messageId: "a",
    conversationId: CONVERSATION
  };
}

const MARKDOWN = artifact("art_md", "markdown", "text/markdown");
const HTML = artifact("art_html", "html", "text/html");
const CHART = artifact("art_png", "image", "image/png");
const BINARY = artifact("art_bin", "unsupported", "application/octet-stream");
const THINKING = assistant("thinking", { status: "pending", isLocal: true });

function openedArtifactId(decision: AutoOpenDecision): string | null {
  return decision.action === "open" ? decision.artifact.artifactId : null;
}

/** 本页发起一轮后的状态：已上标记，且刚渲染过"发送中"那一帧。 */
function armedTurn(waiting: ChatMessageView[] = [user("u1"), THINKING]) {
  const state = createAutoOpenState();
  state.armed.add(CONVERSATION);
  assert.equal(observeAutoOpenFrame(state, CONVERSATION, waiting, DESKTOP).action, "wait");
  return state;
}

describe("artifact auto-open (T-828)", () => {
  test("new conversation: the first reply's file opens without a click", () => {
    const state = createAutoOpenState();
    assert.equal(observeAutoOpenFrame(state, null, [], DESKTOP).action, "wait");
    state.armed.add(CONVERSATION);
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, [user("local_u", "pending"), THINKING], DESKTOP).action, "wait");
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, [user("u1"), assistant("a1", { artifacts: [HTML] })], DESKTOP)), "art_html");
    assert.equal(state.armed.has(CONVERSATION), false);
  });

  test("fires once per turn: a later message in the same turn does not open again", () => {
    const state = armedTurn();
    const first = [user("u1"), assistant("a1", { artifacts: [HTML] })];
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, first, DESKTOP)), "art_html");
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, [...first, assistant("a2", { artifacts: [MARKDOWN] })], DESKTOP).action, "wait");
  });

  test("several files: only the last openable one opens", () => {
    const state = armedTurn();
    const decision = observeAutoOpenFrame(state, CONVERSATION, [user("u1"), assistant("a1", { artifacts: [MARKDOWN, HTML, CHART] })], DESKTOP);
    assert.equal(openedArtifactId(decision), "art_html");
  });

  test("image-only or unsupported-only replies never open", () => {
    for (const artifacts of [[CHART], [BINARY], [CHART, BINARY]]) {
      const state = armedTurn();
      const decision = observeAutoOpenFrame(state, CONVERSATION, [user("u1"), assistant("a1", { artifacts })], DESKTOP);
      assert.equal(decision.action, "disarm");
      assert.equal(state.armed.has(CONVERSATION), false);
    }
  });

  test("an image MIME is never auto-opened, whatever its previewMode says", () => {
    assert.equal(canAutoOpen(artifact("svg", "html", "image/svg+xml")), false);
  });

  test("phone viewport never opens; the lg breakpoint does", () => {
    assert.equal(AUTO_OPEN_MIN_VIEWPORT_WIDTH, 1024);
    const settled = [user("u1"), assistant("a1", { artifacts: [HTML] })];

    const phone = armedTurn();
    assert.equal(observeAutoOpenFrame(phone, CONVERSATION, settled, PHONE).action, "disarm");

    const smallestDesktop = armedTurn();
    assert.equal(openedArtifactId(observeAutoOpenFrame(smallestDesktop, CONVERSATION, settled, AUTO_OPEN_MIN_VIEWPORT_WIDTH)), "art_html");
  });

  test("a send handed over to polling opens when the streamed reply settles", () => {
    const state = armedTurn();
    const reply = (status: ChatMessageView["status"]) => [user("u1"), assistant("a1", { status })];
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, reply("pending"), DESKTOP).action, "wait");
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, reply("streaming"), DESKTOP).action, "wait");
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, [user("u1"), assistant("a1", { artifacts: [HTML] })], DESKTOP)), "art_html");
  });

  test("regenerate: the replayed reply's file opens", () => {
    const state = createAutoOpenState();
    const history = [user("u0"), assistant("a0", { artifacts: [MARKDOWN] })];
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, history, DESKTOP).action, "wait");
    state.armed.add(CONVERSATION);
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, [user("u0"), assistant("regen", { status: "pending", isLocal: true })], DESKTOP).action, "wait");
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, [user("u0"), assistant("a1", { artifacts: [HTML] })], DESKTOP)), "art_html");
  });

  test("a failed reply ends the turn without opening", () => {
    const state = armedTurn();
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, [user("u1"), assistant("failed_1", { status: "failed" })], DESKTOP).action, "disarm");
    assert.equal(state.armed.has(CONVERSATION), false);
  });

  test("a reply without files ends the turn", () => {
    const state = armedTurn();
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, [user("u1"), assistant("a1")], DESKTOP).action, "disarm");
  });

  test("entering a conversation never opens, even with files and an in-flight mark", () => {
    const state = createAutoOpenState();
    observeAutoOpenFrame(state, "web_other", [user("x0"), assistant("x1")], DESKTOP);
    state.armed.add(CONVERSATION);
    const loaded = [user("u0"), assistant("a0", { artifacts: [HTML] }), assistant("restored-thinking", { status: "pending" })];
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, loaded, DESKTOP).action, "wait");
    assert.equal(state.armed.has(CONVERSATION), true);
  });

  test("a turn this page did not start never opens (polling after refresh, another channel)", () => {
    const state = createAutoOpenState();
    const frames: ChatMessageView[][] = [
      [user("u1"), assistant("a1", { status: "pending" })],
      [user("u1"), assistant("a1", { status: "streaming" })],
      [user("u1"), assistant("a1", { artifacts: [HTML] })]
    ];
    for (const frame of frames) {
      assert.equal(observeAutoOpenFrame(state, CONVERSATION, frame, DESKTOP).action, "wait");
    }
  });

  test("loading an earlier page is history; the turn's own file still opens afterwards", () => {
    const waiting = [user("u1"), assistant("a0"), THINKING];
    const state = armedTurn(waiting);

    const older = [assistant("old1", { artifacts: [MARKDOWN] }), assistant("old2", { artifacts: [HTML] }), ...waiting];
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, older, DESKTOP).action, "wait");
    assert.equal(state.armed.has(CONVERSATION), true);

    const settled = older.slice(0, -1).concat([assistant("a1", { artifacts: [BINARY, MARKDOWN] })]);
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, settled, DESKTOP)), "art_md");
  });

  test("a restored thinking placeholder after the reply does not hide the file", () => {
    const state = armedTurn();
    const settled = [user("u1"), assistant("a1", { artifacts: [HTML] }), assistant("restored-thinking", { status: "pending" })];
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, settled, DESKTOP)), "art_html");
  });

  test("collapsing the rail during the turn suppresses the auto-open until the next send", () => {
    const state = armedTurn();
    state.armed.clear();
    const settled = [user("u1"), assistant("a1", { artifacts: [HTML] })];
    assert.equal(observeAutoOpenFrame(state, CONVERSATION, settled, DESKTOP).action, "wait");
    assert.equal(state.armed.has(CONVERSATION), false);

    state.armed.add(CONVERSATION);
    const nextTurn = [...settled, user("u2"), assistant("a2", { artifacts: [MARKDOWN] })];
    assert.equal(openedArtifactId(observeAutoOpenFrame(state, CONVERSATION, nextTurn, DESKTOP)), "art_md");
  });

  test("the turn stays armed while a different conversation is being viewed", () => {
    const state = armedTurn();
    observeAutoOpenFrame(state, "web_other", [user("x0"), assistant("x1", { artifacts: [HTML] })], DESKTOP);
    assert.equal(state.armed.has(CONVERSATION), true);
  });
});

describe("newlySettledAssistants", () => {
  test("unchanged history yields nothing", () => {
    const history = [user("u0"), assistant("a0", { artifacts: [HTML] })];
    assert.deepEqual(newlySettledAssistants(history, snapshotMessages(CONVERSATION, history)), []);
  });

  test("collects settled replies back to the first previously settled message", () => {
    const before = snapshotMessages(CONVERSATION, [user("u0"), assistant("a0")]);
    const after = [user("u0"), assistant("a0"), user("u1"), assistant("a1"), assistant("a2")];
    assert.deepEqual(newlySettledAssistants(after, before).map((message) => message.messageId), ["a1", "a2"]);
  });

  test("stops at a message that was already seen but not settled", () => {
    const frame = [user("u0"), assistant("a0"), user("u1"), assistant("a1", { status: "pending" })];
    assert.deepEqual(newlySettledAssistants(frame, snapshotMessages(CONVERSATION, frame)), []);
  });
});

describe("lastAutoOpenable", () => {
  test("returns null when nothing is openable", () => {
    assert.equal(lastAutoOpenable([assistant("a1"), assistant("a2", { artifacts: [CHART] })]), null);
  });

  test("prefers the last message over an earlier one", () => {
    const messages = [assistant("a1", { artifacts: [HTML] }), assistant("a2", { artifacts: [BINARY] })];
    assert.equal(lastAutoOpenable(messages)?.artifactId, "art_html");
  });
});

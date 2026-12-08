import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";

const renderers = () => import("../src/admin/platform-ui/unified-app.js");

for (const [name, render] of [
  ["owner platform page", () => renderers().then((m) => m.renderPlatformPage({ role: "owner" }))],
  ["partner platform page", () => renderers().then((m) => m.renderPlatformPage({ role: "partner" }))],
  ["login shell", () => renderers().then((m) => m.renderLoginShell())],
] as const) {
  test(`${name} renders with every referenced CSS variable defined and no raw color outside the token block`, async () => {
    const html = await render();
    assert.ok(html.length > 1000);

    const referenced = new Set(Array.from(html.matchAll(/var\((--[a-z0-9-]+)/g), (match) => match[1]!));
    const defined = new Set(Array.from(html.matchAll(/(--[a-z0-9-]+)\s*:/g), (match) => match[1]!));
    assert.ok(referenced.size > 0);
    // --dot 由 dot() 按实例内联赋值，页面未渲染状态点时不出现。
    assert.deepEqual([...referenced].filter((name) => name !== "--dot" && !defined.has(name)), []);

    const tokenBlock = html.slice(html.indexOf(":root{"), html.indexOf("}", html.indexOf(":root{")));
    const outside = html.replace(tokenBlock, "");
    assert.deepEqual(outside.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], []);

    for (const token of ["--danger-line", "--neutral-ink", "--warn-line", "--audit-ink", "--brand-focus", "--surface-inset"]) {
      assert.ok(referenced.has(token), `${token} 未被页面使用`);
    }
  });
}

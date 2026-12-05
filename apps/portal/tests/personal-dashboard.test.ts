import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { mgDashboardProfile } from "../src/lib/personal-dashboard/mg";
import {
  dashboardPreferenceStorageKey,
  isDashboardSectionVisible,
  normalizeDashboardPreferences,
  parseDashboardPreferences
} from "../src/lib/personal-dashboard/preferences";
import { createDashboardManifest, getDashboardProfile, listDashboardProfiles } from "../src/lib/personal-dashboard/registry";

test("personal dashboard exposes only registered public profiles", () => {
  assert.deepEqual(listDashboardProfiles().map((profile) => profile.id), ["mg"]);
  assert.equal(getDashboardProfile("mg"), mgDashboardProfile);
  assert.equal(getDashboardProfile("nobody"), null);
  assert.equal(getDashboardProfile("../admin"), null);
});

test("mg sample strategy counts reconcile with the summary", () => {
  assert.equal(mgDashboardProfile.strategies.length, 6);
  assert.equal(
    mgDashboardProfile.strategies.reduce((total, strategy) => total + strategy.signalCount, 0),
    mgDashboardProfile.summary.signalCount
  );
  assert.ok(mgDashboardProfile.signals.every((signal) =>
    mgDashboardProfile.strategies.some((strategy) => strategy.id === signal.strategyId)
  ));
});

test("dashboard preferences discard malformed values and duplicate sections", () => {
  assert.deepEqual(normalizeDashboardPreferences({
    hiddenSections: ["logs", "logs", "unknown", 7, "signals"],
    density: "comfortable"
  }), {
    hiddenSections: ["logs", "signals"],
    density: "comfortable"
  });
  assert.deepEqual(parseDashboardPreferences("not-json"), { hiddenSections: [], density: "compact" });
  assert.deepEqual(normalizeDashboardPreferences(null), { hiddenSections: [], density: "compact" });
  assert.notEqual(dashboardPreferenceStorageKey("mg"), dashboardPreferenceStorageKey("another-user"));
});

test("section visibility combines profile defaults with local overrides", () => {
  const preferences = normalizeDashboardPreferences({ hiddenSections: ["logs"], density: "compact" });
  assert.equal(isDashboardSectionVisible(mgDashboardProfile, preferences, "logs"), false);
  assert.equal(isDashboardSectionVisible(mgDashboardProfile, preferences, "signals"), true);
  assert.equal(isDashboardSectionVisible(
    { ...mgDashboardProfile, defaultSections: ["strategies"] },
    { hiddenSections: [], density: "compact" },
    "logs"
  ), false);
});

test("manifest is generated from the same profile and stays inside its PWA scope", () => {
  const manifest = createDashboardManifest(mgDashboardProfile);
  assert.equal(manifest.start_url, "/pwa/mg");
  assert.equal(manifest.scope, "/pwa/mg");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.name, "老法师 · 策略工作台");
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ["192x192", "512x512"]);
  for (const icon of manifest.icons) {
    assert.equal(existsSync(new URL(`../public${icon.src}`, import.meta.url)), true);
  }
});


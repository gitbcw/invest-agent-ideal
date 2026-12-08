import assert from "node:assert/strict";
import test from "node:test";

import { parseOnboardingWizardPayload } from "../src/lib/onboarding-wizard-payload";

test("onboarding wizard payload accepts the fields the wizard sends", () => {
  const parsed = parseOnboardingWizardPayload({
    style: "trend",
    portfolioText: "贵州茅台 600519",
    notify: { dailyReview: { enabled: true, time: "19:00" } },
  });
  assert.ok(parsed.ok);
});

test("onboarding wizard payload accepts an empty body", () => {
  assert.ok(parseOnboardingWizardPayload({}).ok);
});

test("onboarding wizard payload rejects browser-supplied scope fields", () => {
  for (const field of ["userId", "projectId", "instanceId", "assistantId"]) {
    const parsed = parseOnboardingWizardPayload({ style: "trend", [field]: "someone-else" });
    assert.equal(parsed.ok, false, `${field} must not be accepted from the request body`);
  }
});

test("onboarding wizard payload rejects wrongly typed fields", () => {
  assert.equal(parseOnboardingWizardPayload({ style: 42 }).ok, false);
  assert.equal(parseOnboardingWizardPayload({ notify: "all" }).ok, false);
});

export { requestPortalConversationOrganize } from "./connector/relay.js";
export { startPortalConnector } from "./connector/runtime.js";
import { logger } from "../lib/logger.js";
import { makeProgressForwarder, portalOrganizeSenders } from "./connector/relay.js";
import { handleCommand, startPortalConnector } from "./connector/runtime.js";
import { scopeFromProject } from "./connector/scope.js";

export const __test__ = {
  handleCommand,
  scopeFromProject,
  makeProgressForwarder,
  registerOrganizeSender: (instanceId: string, sender: (payload: Record<string, unknown>) => Promise<unknown>) => {
    portalOrganizeSenders.set(instanceId, sender);
  },
  unregisterOrganizeSender: (instanceId: string) => {
    portalOrganizeSenders.delete(instanceId);
  },
};

if (process.argv[1]?.endsWith("src/portal/connector.ts") || process.argv[1]?.endsWith("dist/portal/connector.js")) {
  const connector = startPortalConnector();
  const shutdown = (signal: string) => {
    logger.info(`收到 ${signal}，停止 Portal connector...`);
    connector.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

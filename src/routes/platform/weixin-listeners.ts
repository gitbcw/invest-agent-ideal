import { logger } from "../../lib/logger.js";
import { getProjectRuntimeContext, listProjectRuntimeContexts } from "../../platform/project-registry.js";
import { projectWeixinManagers, projectWeixinManager } from "./partner.js";

export async function projectWeixinManagerForInstance(instanceId: string) {
  const project = await getProjectRuntimeContext(instanceId);
  return projectWeixinManager(project);
}

export async function autoStartPlatformWeixinListeners() {
  if (process.env.PLATFORM_WEIXIN_AUTO_START === "false") {
    logger.info("Platform 项目微信监听自动恢复已关闭");
    return;
  }

  const projects = await listProjectRuntimeContexts();
  let startedProjects = 0;
  for (const project of projects) {
    const manager = projectWeixinManager(project);
    const state = manager.getState();
    if (!state.accounts?.length) {
      continue;
    }
    try {
      await manager.ensureListenerStarted();
      startedProjects += 1;
      logger.info(`Platform 项目微信监听已恢复: ${project.instanceId} accounts=${state.accounts.length}`);
    } catch (error) {
      logger.warn(`Platform 项目微信监听恢复失败: ${project.instanceId} ${(error as Error).message}`);
    }
  }
  logger.info(`Platform 项目微信监听自动恢复完成: projects=${startedProjects}`);
}

export function stopPlatformWeixinListeners() {
  for (const [instanceId, manager] of projectWeixinManagers.entries()) {
    try {
      manager.stop();
    } catch (error) {
      logger.warn(`Platform 项目微信监听停止失败: ${instanceId} ${(error as Error).message}`);
    }
  }
}
export function deletePlatformWeixinManager(instanceId: string) {
  const manager = projectWeixinManagers.get(instanceId);
  if (!manager) return;
  try {
    manager.stop();
  } catch (error) {
    logger.warn(`Platform 项目微信监听停止失败: ${instanceId} ${(error as Error).message}`);
  }
  projectWeixinManagers.delete(instanceId);
}

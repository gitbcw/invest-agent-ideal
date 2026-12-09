import type { ConnectorCapability } from "@/lib/protocol/types";
/** 模拟连接器扩展命令的汇总表。新增命令族：建一个文件，在下面加一行。 */
import { attentionCommands } from "./attention";
import { automationCommands } from "./automation";
import { chatCommands } from "./chat";
import { miscCommands } from "./misc";
import { preferencesCommands } from "./preferences";
import { screenCommands } from "./screen";
import { skillsCommands } from "./skills";
import { strategiesCommands } from "./strategies";
import { usageCommands } from "./usage";

export type { MockCommand, MockCommandContext, MockCommandResult, MockCommandTable } from "./types";

/** 注册时向 Portal 声明的能力。只有协议 ConnectorCapability 里有名字的命令才能声明；
 * 页面按能力决定是否显示入口，不声明的话对应功能在模拟环境下不会出现。 */
export const extraMockCapabilities: ConnectorCapability[] = [
  "automation.list",
  "automation.get",
  "automation.create",
  "automation.update",
  "automation.activate",
  "automation.pause",
  "automation.batch_action",
  "automation.run_now",
  "automation.runs.list",
  "automation.run.get",
  "automation.continue_in_chat"
];

export const extraMockCommands = {
  ...attentionCommands,
  ...automationCommands,
  ...chatCommands,
  ...miscCommands,
  ...preferencesCommands,
  ...screenCommands,
  ...skillsCommands,
  ...strategiesCommands,
  ...usageCommands,
};

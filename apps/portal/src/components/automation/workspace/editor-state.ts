import type { AutomationSchedule, AutomationTask, UserAsset } from "@/lib/protocol";
import type { AutomationTemplate } from "@/lib/automation-templates";

export const AUTOMATION_INPUT_FORMATS = new Set([
  "markdown",
  "html",
  "csv",
  "xlsx",
  "pdf",
  "png",
  "jpeg",
  "webp",
  "svg",
]);

export type EditorState = {
  name: string;
  description: string;
  frequency: AutomationSchedule["frequency"];
  time: string;
  weekdays: number[];
  deliveryEnabled: boolean;
  deliveryMode: "wechat_summary" | "wechat_on_condition";
  file: File | null;
  selectedAsset: UserAsset | null;
  fileError: string | null;
  existingInputs: AutomationTask["revision"]["inputs"];
  existingTask?: AutomationTask;
};

export function emptyEditor(): EditorState {
  return {
    name: "",
    description: "",
    frequency: "daily",
    time: "07:30",
    weekdays: [1],
    deliveryEnabled: false,
    deliveryMode: "wechat_summary",
    file: null,
    selectedAsset: null,
    fileError: null,
    existingInputs: [],
  };
}

export function editorFromTask(task: AutomationTask): EditorState {
  const delivery = task.revision.delivery;
  return {
    ...emptyEditor(),
    name: task.revision.name,
    description: task.revision.description || task.revision.instruction || "",
    frequency: task.revision.schedule.frequency === "weekdays" ? "trading_days" : task.revision.schedule.frequency,
    time: task.revision.schedule.time,
    weekdays: task.revision.schedule.weekdays || [1],
    deliveryEnabled: delivery?.mode !== "none" && Boolean(delivery),
    deliveryMode:
      delivery?.mode === "wechat_on_condition"
        ? "wechat_on_condition"
        : "wechat_summary",
    existingInputs: task.revision.inputs || [],
    existingTask: task,
  };
}

export function applyTemplate(state: EditorState, template: AutomationTemplate) {
  const preset = template.preset;
  state.name = String(preset.name || template.name);
  state.description = String(preset.instruction || preset.description || "");
  state.frequency = preset.schedule?.frequency || "daily";
  state.time = preset.schedule?.time || "07:30";
  state.weekdays = preset.schedule?.weekdays || [1];
  state.deliveryEnabled =
    preset.delivery?.mode !== "none" && Boolean(preset.delivery);
  state.deliveryMode =
    preset.delivery?.mode === "wechat_on_condition"
      ? "wechat_on_condition"
      : "wechat_summary";
}

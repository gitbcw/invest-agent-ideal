/**
 * 网关可选模型列表与「自动」选项。
 *
 * 静态数据为兜底展示；运行时会经 /api/models 提供实时路由状态与计价，
 * 拉取失败时回退到这里的快照。
 * 展示口径（owner 2026-08-17）：输入/输出双价（元/百万 tokens），
 * 峰谷模型统一按峰值。GPT 系列裁撤（owner 2026-08-26，同日二次修订）：
 * sol/5.5 禁用，terra + luna 可用且 terra 优先。
 * GPT-5.6 Terra/Luna 临时禁用（owner 2026-10-04）：选择器出册，默认走自动国产链。
 * DeepSeek 4.1 统一合并（owner 2026-09-10，同日二次裁决）：全系统只保留
 * deepseek-flash（V4.1-Flash）一个 DeepSeek 模型；旧 v4-pro / v4-flash /
 * vision-exp 全部出册（历史用量行的显示名仅在 UsageShell 维护）。
 * 国产链首选换挡（owner 2026-10-17）：V4.1-Flash-1017 快照上线，自动路由
 * 国产首选由 glm-5.3-flash 换为 deepseek-flash，glm 降为次选。
 */
export interface ModelOption {
  /** 网关上的模型 id，传给 conversation.chat payload 的 model 字段 */
  value: string;
  /** UI 显示名 */
  label: string;
  /** 第二行灰字：一句话定位说明 */
  description: string;
  /** 每百万 tokens 输入价（元）；峰谷模型为峰值价 */
  inputPrice: number | null;
  /** 每百万 tokens 输出价（元）；峰谷模型为峰值价 */
  outputPrice: number | null;
}

export const AUTO_MODEL_VALUE = "auto";

/** 生产端 GPT-5.6 Terra/Luna 暂时不可用，默认走自动路由。 */
export const DEFAULT_MODEL_VALUE = AUTO_MODEL_VALUE;

/** 兜底快照（与 runtime 注册表同步维护，峰谷按峰值）。 */
export const FALLBACK_MODEL_OPTIONS: ModelOption[] = [
  { value: "deepseek-flash", label: "DeepSeek V4.1 Flash", description: "全模态档，支持图片理解与工具调用，国产首选", inputPrice: 2.0, outputPrice: 8.0 },
  { value: "glm-5.3-flash", label: "GLM-5.3 Flash", description: "智谱全模态轻量档，国产链次选", inputPrice: 0.8, outputPrice: 2.8 },
  // qwen3.7-flash 下线、qwen3.8-flash 顶替（owner 2026-09-11）；官方牌价
  // （百炼北京区域 8-27 降价后）：0.8 / 2.7 元每百万 tokens。
  { value: "qwen3.8-flash", label: "Qwen3.8 Flash", description: "极速多模态档，支持图片理解，图片轮兜底", inputPrice: 0.8, outputPrice: 2.7 },
  { value: "doubao-seed-2-1-turbo-260628", label: "豆包 Seed 2.1 Turbo", description: "多模态档，支持图片理解，仅手动可选", inputPrice: 6, outputPrice: 30 },
];

/** 兼容旧引用的形状（仅 value/label）。 */
export const MODEL_OPTIONS = FALLBACK_MODEL_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }));

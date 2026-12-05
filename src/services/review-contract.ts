/**
 * 复盘方法契约与结果的数据形状（T-837）。设计见 docs/review-method-design.md。
 *
 * 契约只有三种输出形态：table（每个实体一行）、entries（一组条目，可带状态与日期）、
 * text（Markdown）。展示组件由形态派生，Portal 不计算任何复盘口径。
 */

export type ReviewShape = "table" | "entries" | "text";

export interface ReviewColumnSpec {
  key: string;
  label: string;
  type: "number" | "text";
  /** 单位写在 label 之外，展示时拼接。 */
  unit: string | null;
}

export interface ReviewTableSpec {
  /** 唯一确定一个实体的列 key，按顺序拼接成实体键。 */
  entityKey: string[];
  /** 可选：行所属的日期列 key（YYYY-MM-DD）。有它的表才能跨周期累积出趋势。 */
  dateKey: string | null;
  columns: ReviewColumnSpec[];
  /** 从属的另一张表（itemId）：行业 → 公司这类下钻关系。 */
  parent: string | null;
}

export interface ReviewEntriesSpec {
  fields: string[];
  /** 可选：条目的状态取值。第一个是初始（未决）状态，有它的条目才能被验证、统计命中。 */
  statuses: string[] | null;
  /** 可选：算命中的状态与算证伪的状态；都必须在 statuses 里。 */
  hit: string | null;
  miss: string | null;
  /** 可选：怎么验证、什么时候验证，自然语言，给 Agent 看。 */
  verify: { when: string; by: string } | null;
  /** 可选：挂载到的表（itemId）。挂载后不单独占位，在下钻与悬停时出现。 */
  attachTo: string | null;
}

export interface ReviewItem {
  /** 稳定标识。改输出形态时换新 id，不原地改。 */
  itemId: string;
  question: string;
  shape: ReviewShape;
  table: ReviewTableSpec | null;
  entries: ReviewEntriesSpec | null;
  /** 每个方法有且只有一个结论项。 */
  conclusion: boolean;
  /** 展示组件，默认按形态选，用户可换。 */
  display: { component: string };
}

export interface ReviewMethodContract {
  schemaVersion: 1;
  name: string;
  /** 对象与范围的自然语言说明，给 Agent 看。 */
  scope: string;
  schedule: { frequency: "trading_days" | "daily" | "weekly" | "monthly"; time: string };
  items: ReviewItem[];
  /** 契约没覆盖、用户要知道的事。 */
  unknowns: string[];
}

export const REVIEW_SHAPES: readonly ReviewShape[] = ["table", "entries", "text"];
export const REVIEW_FREQUENCIES: readonly ReviewMethodContract["schedule"]["frequency"][] = ["trading_days", "daily", "weekly", "monthly"];
export const REVIEW_ITEM_ID_RE = /^[a-z][a-z0-9_]{0,40}$/;
const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export class ReviewContractError extends Error {
  readonly code = "REVIEW_CONTRACT_INVALID";
  constructor(message: string) {
    super(message);
    this.name = "ReviewContractError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, where: string, max = 2000): string {
  if (typeof value !== "string" || !value.trim()) throw new ReviewContractError(`${where} 必须是非空文本`);
  if (value.length > max) throw new ReviewContractError(`${where} 超过 ${max} 字`);
  return value.trim();
}

function checkColumns(columns: unknown, where: string): ReviewColumnSpec[] {
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 40) {
    throw new ReviewContractError(`${where} 需要 1 到 40 列`);
  }
  const seen = new Set<string>();
  const labelSeen = new Set<string>();
  return columns.map((column, index) => {
    const at = `${where} 第 ${index + 1} 列`;
    if (!isRecord(column)) throw new ReviewContractError(`${at} 不是对象`);
    const key = text(column.key, `${at} 的 key`, 40);
    if (!KEY_RE.test(key)) throw new ReviewContractError(`${at} 的 key「${key}」只能用小写字母、数字、下划线，且以字母开头`);
    const label = text(column.label, `${at} 的 label`, 40);
    if (seen.has(key)) throw new ReviewContractError(`${at} 的 key「${key}」重复`);
    if (labelSeen.has(label)) throw new ReviewContractError(`${at} 的 label「${label}」与其它列重复`);
    seen.add(key);
    labelSeen.add(label);
    if (column.type !== "number" && column.type !== "text") throw new ReviewContractError(`${at} 的 type 只能是 number 或 text`);
    const unit = column.unit === undefined || column.unit === null ? null : text(column.unit, `${at} 的 unit`, 12);
    return { key, label, type: column.type, unit };
  });
}

/** 校验并归一化一份契约草稿；不合法时抛 ReviewContractError，消息可直接给模型看。 */
export function normalizeReviewContract(input: unknown): ReviewMethodContract {
  if (!isRecord(input)) throw new ReviewContractError("契约必须是对象");
  if (input.schemaVersion !== 1) throw new ReviewContractError("schemaVersion 必须是 1");
  const name = text(input.name, "name", 40);
  const scope = text(input.scope, "scope", 2000);
  const schedule = input.schedule;
  if (!isRecord(schedule) || !REVIEW_FREQUENCIES.includes(schedule.frequency as never)) {
    throw new ReviewContractError("schedule.frequency 只能是 trading_days / daily / weekly / monthly");
  }
  if (typeof schedule.time !== "string" || !TIME_RE.test(schedule.time)) throw new ReviewContractError("schedule.time 需要 HH:mm");
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 30) {
    throw new ReviewContractError("items 需要 1 到 30 个复盘项");
  }
  const items = input.items.map((raw, index): ReviewItem => {
    const at = `第 ${index + 1} 个复盘项`;
    if (!isRecord(raw)) throw new ReviewContractError(`${at} 不是对象`);
    const itemId = text(raw.itemId, `${at} 的 itemId`, 40);
    if (!REVIEW_ITEM_ID_RE.test(itemId)) throw new ReviewContractError(`${at} 的 itemId「${itemId}」只能用小写字母、数字、下划线，且以字母开头`);
    const question = text(raw.question, `${at} 的 question`, 2000);
    const shape = raw.shape as ReviewShape;
    if (!REVIEW_SHAPES.includes(shape)) throw new ReviewContractError(`${at} 的 shape 只能是 table / entries / text`);
    const conclusion = raw.conclusion === true;
    let table: ReviewTableSpec | null = null;
    let entries: ReviewEntriesSpec | null = null;
    if (shape === "table") {
      if (!isRecord(raw.table)) throw new ReviewContractError(`${at} 是 table 形态，需要 table 定义`);
      const columns = checkColumns(raw.table.columns, `${at} 的 table.columns`);
      const keys = new Set(columns.map((column) => column.key));
      const entityKey = Array.isArray(raw.table.entityKey) ? raw.table.entityKey : [];
      if (entityKey.length === 0 || entityKey.length > 3) throw new ReviewContractError(`${at} 的 table.entityKey 需要 1 到 3 列`);
      for (const key of entityKey) {
        if (typeof key !== "string" || !keys.has(key)) throw new ReviewContractError(`${at} 的 table.entityKey「${String(key)}」不在 columns 里`);
      }
      const textKeys = columns.filter((column) => column.type === "text").map((column) => column.key);
      for (const key of entityKey) {
        if (!textKeys.includes(key)) throw new ReviewContractError(`${at} 的 table.entityKey「${key}」必须是文本列`);
      }
      const dateKey = raw.table.dateKey ?? null;
      if (dateKey !== null && (typeof dateKey !== "string" || !keys.has(dateKey))) {
        throw new ReviewContractError(`${at} 的 table.dateKey「${String(dateKey)}」不在 columns 里`);
      }
      const parent = raw.table.parent ?? null;
      if (parent !== null && typeof parent !== "string") throw new ReviewContractError(`${at} 的 table.parent 需要是 itemId 或 null`);
      table = { entityKey: entityKey as string[], dateKey: dateKey as string | null, columns, parent };
    } else if (shape === "entries") {
      if (!isRecord(raw.entries)) throw new ReviewContractError(`${at} 是 entries 形态，需要 entries 定义`);
      const fields = raw.entries.fields;
      if (!Array.isArray(fields) || fields.length === 0 || fields.length > 20) throw new ReviewContractError(`${at} 的 entries.fields 需要 1 到 20 个字段名`);
      const fieldList = fields.map((field) => text(field, `${at} 的 entries.fields`, 40));
      if (new Set(fieldList).size !== fieldList.length) throw new ReviewContractError(`${at} 的 entries.fields 有重复`);
      const statuses = raw.entries.statuses === undefined || raw.entries.statuses === null
        ? null
        : (Array.isArray(raw.entries.statuses) && raw.entries.statuses.length > 0
          ? raw.entries.statuses.map((status) => text(status, `${at} 的 entries.statuses`, 20))
          : null);
      if (statuses === null && raw.entries.statuses !== undefined && raw.entries.statuses !== null) {
        throw new ReviewContractError(`${at} 的 entries.statuses 需要至少一个状态`);
      }
      let verify: ReviewEntriesSpec["verify"] = null;
      if (raw.entries.verify !== undefined && raw.entries.verify !== null) {
        if (!isRecord(raw.entries.verify)) throw new ReviewContractError(`${at} 的 entries.verify 需要是 {when, by}`);
        verify = { when: text(raw.entries.verify.when, `${at} 的 entries.verify.when`, 500), by: text(raw.entries.verify.by, `${at} 的 entries.verify.by`, 500) };
      }
      if (statuses && !verify) throw new ReviewContractError(`${at} 声明了状态，就要写明 entries.verify（什么时候、怎么验证）`);
      let hit: string | null = null;
      let miss: string | null = null;
      if (statuses) {
        if (raw.entries.hit === undefined || raw.entries.miss === undefined) throw new ReviewContractError(`${at} 声明了状态，就要写明 entries.hit（算命中）与 entries.miss（算证伪）各是哪个状态`);
        hit = text(raw.entries.hit, `${at} 的 entries.hit`, 20);
        miss = text(raw.entries.miss, `${at} 的 entries.miss`, 20);
        if (!statuses.includes(hit) || !statuses.includes(miss) || hit === miss) {
          throw new ReviewContractError(`${at} 的 entries.hit 与 entries.miss 必须是 statuses 里两个不同的状态`);
        }
        if (hit === statuses[0] || miss === statuses[0]) throw new ReviewContractError(`${at} 的 statuses 第一个状态是初始（未决）状态，不能同时是 hit 或 miss`);
      }
      const attachTo = raw.entries.attachTo ?? null;
      if (attachTo !== null && typeof attachTo !== "string") throw new ReviewContractError(`${at} 的 entries.attachTo 需要是 itemId 或 null`);
      entries = { fields: fieldList, statuses, hit, miss, verify, attachTo };
    }
    const display = isRecord(raw.display) && typeof raw.display.component === "string" && raw.display.component.trim()
      ? { component: raw.display.component.trim() }
      : { component: shape };
    if (conclusion && shape !== "text") throw new ReviewContractError(`${at} 标记为结论项，结论项必须是 text 形态`);
    return { itemId, question, shape, table, entries, conclusion, display };
  });
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.itemId)) throw new ReviewContractError(`itemId「${item.itemId}」重复`);
    ids.add(item.itemId);
  }
  for (const item of items) {
    const ref = item.table?.parent ?? item.entries?.attachTo;
    if (ref && (!ids.has(ref) || ref === item.itemId)) throw new ReviewContractError(`复盘项「${item.itemId}」引用的「${ref}」不存在（或指向了自己）`);
    if (item.table?.parent) {
      const parentTable = items.find((candidate) => candidate.itemId === item.table!.parent)?.table;
      if (!parentTable) throw new ReviewContractError(`复盘项「${item.itemId}」的 parent 必须是一张表`);
    }
    if (item.entries?.attachTo) {
      const target = items.find((candidate) => candidate.itemId === item.entries!.attachTo);
      if (!target?.table) throw new ReviewContractError(`复盘项「${item.itemId}」的 attachTo 必须是一张表`);
    }
  }
  if (items.filter((item) => item.conclusion).length !== 1) {
    throw new ReviewContractError("有且只有一个复盘项可以标记为结论项（conclusion: true）");
  }
  const unknowns = Array.isArray(input.unknowns) ? input.unknowns.map((item) => text(item, "unknowns", 500)) : [];
  return { schemaVersion: 1, name, scope, schedule: { frequency: schedule.frequency as never, time: schedule.time }, items, unknowns };
}

// ===== 结果 =====

export interface ReviewTableRow {
  entity: Record<string, string>;
  date: string | null;
  values: Record<string, number | null>;
  texts: Record<string, string>;
}

export interface ReviewResultEntry {
  /** 条目的稳定键：同一事项在后续周期里沿用同一个 id，才能被回读并更新状态。 */
  id: string;
  fields: Record<string, string>;
  status: string | null;
  date: string | null;
  verifiedAt: string | null;
  note: string | null;
}

export interface ReviewResultItemInput {
  itemId: string;
  rows?: unknown;
  entries?: unknown;
  text?: unknown;
}

export interface ReviewResultItem {
  itemId: string;
  rows: ReviewTableRow[];
  entries: ReviewResultEntry[];
  text: string | null;
}

export class ReviewResultError extends Error {
  readonly code = "REVIEW_RESULT_INVALID";
  constructor(message: string) {
    super(message);
    this.name = "ReviewResultError";
  }
}

const MAX_ROWS = 2000;
const MAX_ENTRIES = 1000;

function parseNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value.replace(/[,，\s]/g, "").replace(/(亿|万|亿元|万元|%|％)$/, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 按契约校验并归一化一次运行的结果；不合法时抛 ReviewResultError。 */
export function normalizeReviewResult(contract: ReviewMethodContract, input: unknown): ReviewResultItem[] {
  if (!isRecord(input) || !Array.isArray(input.items)) throw new ReviewResultError("结果必须是 { items: [...] }");
  const byId = new Map(contract.items.map((item) => [item.itemId, item]));
  const seen = new Set<string>();
  const output: ReviewResultItem[] = [];
  for (const raw of input.items) {
    if (!isRecord(raw)) throw new ReviewResultError("items 里的每一项都要是对象");
    const itemId = text(raw.itemId, "结果的 itemId", 40);
    const item = byId.get(itemId);
    if (!item) throw new ReviewResultError(`结果里的「${itemId}」不在契约里`);
    if (seen.has(itemId)) throw new ReviewResultError(`结果里的「${itemId}」出现了两次`);
    seen.add(itemId);
    const normalized: ReviewResultItem = { itemId, rows: [], entries: [], text: null };
    if (item.shape === "table") {
      const spec = item.table!;
      if (raw.rows !== undefined && !Array.isArray(raw.rows)) throw new ReviewResultError(`「${itemId}」的 rows 必须是数组`);
      const rows = (raw.rows as unknown[] | undefined) ?? [];
      if (rows.length > MAX_ROWS) throw new ReviewResultError(`「${itemId}」超过 ${MAX_ROWS} 行`);
      const entitySeen = new Set<string>();
      normalized.rows = rows.map((row, index) => {
        const at = `「${itemId}」第 ${index + 1} 行`;
        if (!isRecord(row)) throw new ReviewResultError(`${at} 不是对象`);
        const entity: Record<string, string> = {};
        for (const key of spec.entityKey) {
          const value = row[key];
          if (typeof value !== "string" || !value.trim()) throw new ReviewResultError(`${at} 缺少实体列「${key}」`);
          entity[key] = value.trim();
        }
        const date = spec.dateKey === null ? null : row[spec.dateKey];
        if (date !== null && (typeof date !== "string" || !DATE_RE.test(date))) throw new ReviewResultError(`${at} 的日期「${spec.dateKey}」需要 YYYY-MM-DD`);
        const entityKey = spec.entityKey.map((key) => entity[key]).join("|");
        const rowKey = date === null ? entityKey : `${entityKey}#${date}`;
        if (entitySeen.has(rowKey)) throw new ReviewResultError(`${at} 与同项里的另一行是同一个实体和日期`);
        entitySeen.add(rowKey);
        const values: Record<string, number | null> = {};
        const texts: Record<string, string> = {};
        for (const column of spec.columns) {
          if (spec.entityKey.includes(column.key)) continue;
          const value = row[column.key];
          if (column.type === "number") {
            const parsed = value === undefined || value === null || value === "" ? null : parseNumber(value);
            values[column.key] = parsed;
          } else {
            texts[column.key] = typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : String(value);
          }
        }
        return { entity, date: date as string | null, values, texts };
      });
    } else if (item.shape === "entries") {
      const spec = item.entries!;
      if (raw.entries !== undefined && !Array.isArray(raw.entries)) throw new ReviewResultError(`「${itemId}」的 entries 必须是数组`);
      const entries = (raw.entries as unknown[] | undefined) ?? [];
      if (entries.length > MAX_ENTRIES) throw new ReviewResultError(`「${itemId}」超过 ${MAX_ENTRIES} 条`);
      const idSeen = new Set<string>();
      normalized.entries = entries.map((entry, index) => {
        const at = `「${itemId}」第 ${index + 1} 条`;
        if (!isRecord(entry)) throw new ReviewResultError(`${at} 不是对象`);
        const id = text(entry.id, `${at} 的 id`, 80);
        if (idSeen.has(id)) throw new ReviewResultError(`${at} 的 id「${id}」重复`);
        idSeen.add(id);
        const fields: Record<string, string> = {};
        for (const field of spec.fields) {
          const value = entry.fields !== undefined && isRecord(entry.fields) ? entry.fields[field] : entry[field];
          fields[field] = typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : String(value);
        }
        const status = entry.status === undefined || entry.status === null || entry.status === "" ? null : text(entry.status, `${at} 的 status`, 20);
        if (status !== null && !spec.statuses?.includes(status)) {
          throw new ReviewResultError(`${at} 的状态「${status}」不在契约里（${(spec.statuses ?? []).join(" / ")}）`);
        }
        const date = entry.date === undefined || entry.date === null || entry.date === "" ? null : entry.date;
        if (date !== null && (typeof date !== "string" || !DATE_RE.test(date))) throw new ReviewResultError(`${at} 的 date 需要 YYYY-MM-DD`);
        const verifiedAt = entry.verifiedAt === undefined || entry.verifiedAt === null || entry.verifiedAt === "" ? null : entry.verifiedAt;
        if (verifiedAt !== null && (typeof verifiedAt !== "string" || !DATE_RE.test(verifiedAt))) throw new ReviewResultError(`${at} 的 verifiedAt 需要 YYYY-MM-DD`);
        const note = typeof entry.note === "string" ? entry.note.trim() : null;
        return { id, fields, status, date: date as string | null, verifiedAt: verifiedAt as string | null, note };
      });
    } else {
      if (raw.text !== undefined && raw.text !== null && typeof raw.text !== "string") throw new ReviewResultError(`「${itemId}」的 text 必须是文本`);
      normalized.text = typeof raw.text === "string" ? raw.text.trim() : null;
    }
    output.push(normalized);
  }
  for (const item of contract.items) {
    if (!seen.has(item.itemId)) throw new ReviewResultError(`结果缺少契约里的「${item.itemId}」（${item.question.slice(0, 30)}）`);
  }
  return output;
}

/** 周期键：日频用交易日，周频用周一日期，月频用当月 1 日。 */
export function reviewPeriodKey(frequency: ReviewMethodContract["schedule"]["frequency"], at = new Date()): string {
  const shanghai = new Date(at.getTime() + 8 * 3600_000);
  const day = shanghai.getUTCDay();
  // 周期键统一用上海日期；周频取当周周一。
  const shifted = frequency === "weekly" ? new Date(shanghai.getTime() - ((day + 6) % 7) * 86400_000) : shanghai;
  const y = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const dayOfMonth = String(shifted.getUTCDate()).padStart(2, "0");
  return frequency === "monthly" ? `${y}-${month}-01` : `${y}-${month}-${dayOfMonth}`;
}

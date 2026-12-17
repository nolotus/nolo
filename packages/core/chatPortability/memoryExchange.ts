import type { ArchiveSource } from "./types";

/** Portable, untrusted observations, not internal memory authority records. */
export interface MemoryExchangeEntry {
  externalId: string;
  content: string;
  category: "fact" | "preference" | "decision" | "goal" | "work-context";
  subject?: string;
  topic?: string;
  observedAt?: string;
  provenance: "user-stated" | "assistant-summary" | "unknown";
  status?: "current" | "historical" | "unknown";
  sourceRef?: string;
}
export interface MemoryExchange {
  format: "nolo-memory-exchange";
  version: 1;
  source: ArchiveSource | "other";
  exportedAt: string;
  entries: MemoryExchangeEntry[];
}
const sources = ["chatgpt","claude","deepseek","grok","gemini","nolo","other"];
const categories = ["fact","preference","decision","goal","work-context"];
const provenances = ["user-stated","assistant-summary","unknown"];
const statuses = ["current","historical","unknown"];
export const MAX_MEMORY_EXCHANGE_BYTES = 1024 * 1024;
const MAX_BYTES = MAX_MEMORY_EXCHANGE_BYTES;
const MAX_ENTRIES = 1000;
const textEncoder = new TextEncoder();
function utf8Bytes(value: string): number {
  return textEncoder.encode(value).byteLength;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected exchange object");
  return value as Record<string,unknown>;
}
function exactKeys(obj: Record<string,unknown>, allowed: string[]) {
  if (Object.keys(obj).some(key=>!allowed.includes(key))) throw new Error("Unknown exchange field");
}
function str(value: unknown,max:number): string {
  if(typeof value!=="string" || !value.trim() || value.length>max || /\u0000/.test(value)) throw new Error("Invalid exchange string");
  return value.trim();
}
function date(value: unknown): string {
  const s=str(value,40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(s) || !Number.isFinite(Date.parse(s))) throw new Error("Invalid exchange timestamp");
  const canonical=new Date(s).toISOString();
  if (canonical !== (s.includes(".") ? s : s.replace("Z",".000Z"))) throw new Error("Invalid exchange timestamp");
  return canonical;
}
function choice<T extends string>(value: unknown, allowed: readonly string[]): T {
  if(typeof value!=="string" || !allowed.includes(value)) throw new Error("Invalid exchange enum");
  return value as T;
}
export function parseMemoryExchange(raw: string): MemoryExchange {
  if(typeof raw!=="string" || utf8Bytes(raw)>MAX_BYTES) throw new Error("Exchange exceeds size limit");
  const root=record(JSON.parse(raw));
  exactKeys(root,["format","version","source","exportedAt","entries"]);
  if(root.format!=="nolo-memory-exchange" || root.version!==1) throw new Error("Unsupported memory exchange version");
  if(!Array.isArray(root.entries) || root.entries.length>MAX_ENTRIES) throw new Error("Invalid exchange entries");
  const seen=new Set<string>();
  const entries=root.entries.map((rawEntry):MemoryExchangeEntry=>{
    const e=record(rawEntry);
    exactKeys(e,["externalId","content","category","subject","topic","observedAt","provenance","status","sourceRef"]);
    const externalId=str(e.externalId,256);
    if(seen.has(externalId)) throw new Error("Duplicate external memory ID");
    seen.add(externalId);
    return {externalId,content:str(e.content,4000),category:choice<MemoryExchangeEntry["category"]>(e.category,categories),
      provenance:choice<MemoryExchangeEntry["provenance"]>(e.provenance,provenances),
      ...(e.subject!==undefined?{subject:str(e.subject,256)}:{}),
      ...(e.topic!==undefined?{topic:str(e.topic,256)}:{}),
      ...(e.observedAt!==undefined?{observedAt:date(e.observedAt)}:{}),
      ...(e.status!==undefined?{status:choice<NonNullable<MemoryExchangeEntry["status"]>>(e.status,statuses)}:{}),
      ...(e.sourceRef!==undefined?{sourceRef:str(e.sourceRef,1024)}:{})};
  });
  return {format:"nolo-memory-exchange",version:1,source:choice<MemoryExchange["source"]>(root.source,sources),exportedAt:date(root.exportedAt),entries};
}
export function serializeMemoryExchange(exchange: MemoryExchange): string {
  const normalized=parseMemoryExchange(JSON.stringify(exchange));
  const pretty=JSON.stringify(normalized,null,2);
  if(utf8Bytes(pretty)<=MAX_BYTES) return pretty;
  const compact=JSON.stringify(normalized);
  if(utf8Bytes(compact)<=MAX_BYTES) return compact;
  throw new Error("Exchange exceeds size limit");
}
/** Review-only bridge: never silently truncate, promote, supersede or import work state. */
export function planMemoryExchange(exchange: MemoryExchange) {
  const validated=parseMemoryExchange(JSON.stringify(exchange));
  return validated.entries.map(entry=>{
    const reason=entry.category==="work-context"?"work-context":
      entry.status==="historical"?"historical":entry.status!=="current"?"unknown-status":
      entry.content.length>500?"over-limit":null;
    return reason?{externalId:entry.externalId,status:"review-required" as const,reason}:
      {externalId:entry.externalId,status:"candidate" as const,item:{content:entry.content,kind:"semantic" as const}};
  });
}

export interface ScanField { id: string; label: string; group: string; sample: string }
export const SCAN_FIELDS: readonly ScanField[];
export const DEFAULT_FIELDS: string[];
export function isScanFieldList(value: unknown): value is string[];

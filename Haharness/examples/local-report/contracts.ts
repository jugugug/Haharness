import { defineCapability } from '@haharness/hacore';

export type Results = readonly { name: string; passed: boolean }[];

export const summary = defineCapability<Results, string>('checks.summary');
export const failures = defineCapability<Results, string>('checks.failures');
export const report = defineCapability<{ results: Results; detailed: boolean }, string>('checks.report');

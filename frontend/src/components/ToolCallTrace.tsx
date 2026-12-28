import React, { useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, WrenchIcon } from './Icons';
import type { ToolCallTraceItem } from '../types';

interface ToolCallTraceProps {
  toolCalls: ToolCallTraceItem[];
}

function formatOutputPreview(output: string): string {
  if (!output) return '';
  try {
    const parsed = JSON.parse(output);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return output;
  }
}

function getStatusBadge(status: ToolCallTraceItem['status']): {
  label: string;
  classes: string;
} {
  if (status === 'running') {
    return {
      label: 'กำลังทำงาน',
      classes: 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300',
    };
  }
  if (status === 'success') {
    return {
      label: 'สำเร็จ',
      classes: 'bg-emerald-500/12 border-emerald-400/25 text-emerald-300',
    };
  }
  if (status === 'timeout') {
    return {
      label: 'หมดเวลา',
      classes: 'bg-amber-500/15 border-amber-400/30 text-amber-300',
    };
  }
  return {
    label: 'ผิดพลาด',
    classes: 'bg-red-500/15 border-red-400/30 text-red-300',
  };
}

export const ToolCallTrace: React.FC<ToolCallTraceProps> = ({ toolCalls }) => {
  const [open, setOpen] = useState(false);

  if (toolCalls.length === 0) return null;

  const runningCalls = toolCalls.filter((tc) => tc.status === 'running');
  const failedCalls = toolCalls.filter((tc) => tc.status === 'error' || tc.status === 'timeout');
  const totalDurationMs = toolCalls.reduce((sum, tc) => sum + (tc.duration_ms ?? 0), 0);

  let summaryText = `ตรวจสอบข้อมูลด้วย Tool ${toolCalls.length} รายการ · ${totalDurationMs} ms`;
  if (runningCalls.length > 0) {
    const runningNames = runningCalls.map((tc) => tc.name).join(', ');
    summaryText = `กำลังตรวจสอบข้อมูล (${runningNames})...`;
  } else if (failedCalls.length > 0) {
    summaryText = `ตรวจสอบข้อมูลด้วย Tool ${toolCalls.length} รายการ (พบข้อผิดพลาด ${failedCalls.length} รายการ)`;
  }

  return (
    <div className="mb-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {runningCalls.length > 0 ? (
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          ) : failedCalls.length > 0 ? (
            <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
          ) : (
            <WrenchIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
          )}
          <span className="text-xs font-medium text-slate-200 truncate">{summaryText}</span>
        </div>
        <span className="text-slate-400 shrink-0">
          {open ? (
            <ChevronDownIcon className="w-3.5 h-3.5" />
          ) : (
            <ChevronRightIcon className="w-3.5 h-3.5" />
          )}
        </span>
      </button>

      {open && (
        <div className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
          {toolCalls.map((tc, index) => {
            const badge = getStatusBadge(tc.status);
            const hasArgs = tc.arguments && Object.keys(tc.arguments).length > 0;
            const formattedOutput = formatOutputPreview(tc.output);

            return (
              <div key={`${tc.tool_call_id}-${index}`} className="p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <WrenchIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="font-mono text-xs text-slate-100 truncate">{tc.name}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    {tc.duration_ms !== null && (
                      <span className="text-slate-400 tabular-nums">{tc.duration_ms} ms</span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-full border font-medium ${badge.classes}`}
                    >
                      {badge.label}
                    </span>
                  </div>
                </div>

                {hasArgs && (
                  <div className="space-y-1">
                    <div className="text-[11px] text-slate-400">พารามิเตอร์ (Arguments)</div>
                    <pre className="max-h-36 overflow-auto rounded-xl bg-black/40 border border-white/[0.06] p-2.5 text-[11px] text-slate-300 font-mono whitespace-pre-wrap break-all">
                      {JSON.stringify(tc.arguments, null, 2)}
                    </pre>
                  </div>
                )}

                {(formattedOutput || tc.error) && (
                  <div className="space-y-1">
                    <div className="text-[11px] text-slate-400">
                      {tc.error ? 'รายละเอียดข้อผิดพลาด' : 'ผลลัพธ์ (Output)'}
                    </div>
                    <pre className="max-h-48 overflow-auto rounded-xl bg-black/40 border border-white/[0.06] p-2.5 text-[11px] text-slate-300 font-mono whitespace-pre-wrap break-all">
                      {tc.error && !formattedOutput ? tc.error : formattedOutput}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

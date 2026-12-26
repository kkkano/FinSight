import type { SelectionItem } from './dashboard';

export type ChatHandoffSourceView = 'dashboard' | 'command_palette' | 'research';

export type ResearchReference =
  | { kind: 'message'; session_id: string; message_id: string; run_id?: string; artifact_id?: string }
  | { kind: 'prediction'; prediction_id: string }
  | { kind: 'report'; report_id: string };

export interface DashboardResearchContext {
  reference?: ResearchReference;
  referenceLabel?: string;
  selections?: SelectionItem[];
  activeSymbol?: string;
  selectedMetric?: { id: string; label?: string; value: number | string | boolean | null; unit?: string | null };
  timeRange?: { start?: string | null; end?: string | null; period?: string | null };
  dataRefs?: string[];
}

export interface ChatHandoff extends DashboardResearchContext {
  draft: string;
  targetSession?: string;
  sourceView: ChatHandoffSourceView;
  sourceTab?: string;
}

export interface PendingChatHandoffContext extends DashboardResearchContext {
  sessionId: string;
  sourceView: ChatHandoffSourceView;
  sourceTab?: string;
}

export type ElementType = 'shape' | 'sticky' | 'text' | 'edge';

export type ShapeVariant = 'rect' | 'pill' | 'diamond';

export interface BaseCanvasElement {
  id: string;
  type: ElementType;
  createdAt: number;
  updatedAt: number;
}

export interface NodeElement extends BaseCanvasElement {
  type: 'shape' | 'sticky' | 'text';
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fill: string;
  stroke: string;
  textColor: string;
  fontSize: number;
  shapeVariant?: ShapeVariant;
}

export interface EdgeElement extends BaseCanvasElement {
  type: 'edge';
  fromId: string;
  toId: string;
  label?: string;
  stroke: string;
}

export type CanvasElement = NodeElement | EdgeElement;

export interface CanvasState {
  elements: CanvasElement[];
  selectedIds: string[];
}

export type ToolCallStatus = 'success' | 'error' | 'pending_confirmation' | 'rejected';

export interface ToolExecutionRecord {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  status: ToolCallStatus;
  message: string;
  affectedIds: string[];
  errorCode?: string;
}

export interface ElementDiff {
  addedIds: string[];
  updatedIds: string[];
  deletedIds: string[];
  summary: string;
}

export interface AgentExecutionLog {
  id: string;
  timestamp: number;
  provider: string;
  model: string;
  userPrompt: string;
  assistantReply: string;
  contextMode: 'full' | 'summary_clipped';
  contextStats: string;
  toolRecords: ToolExecutionRecord[];
  diff?: ElementDiff;
  beforeSnapshot?: CanvasElement[];
  undone?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  referencedIds?: string[];
  toolRecords?: ToolExecutionRecord[];
  logId?: string;
}

export interface PendingConfirmation {
  id: string;
  title: string;
  description: string;
  affectedIds: string[];
  toolCalls: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
  }>;
  assistantDraftReply?: string;
  contextMode: 'full' | 'summary_clipped';
  contextStats: string;
  userPrompt: string;
}

export type ProviderKind = 'deepseek' | 'openai_compatible' | 'mock';

export interface AgentConfig {
  provider: ProviderKind;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export const TIMEZONE = 'Asia/Ho_Chi_Minh' as const;
export const DEFAULT_GRACE_MINUTES = 15;
export const DEFAULT_OVERDUE_THRESHOLD_MINUTES = 120;

export const LESSON_STATUSES = [
  'scheduled',
  'pending_approval',
  'postponed',
  'cancelled',
  'sending',
  'sent',
  'failed',
  'overdue',
] as const;

export type LessonStatus = (typeof LESSON_STATUSES)[number];

export const ZALO_MODES = ['fake', 'dry-run', 'real'] as const;
export type ZaloMode = (typeof ZALO_MODES)[number];

export const ZALO_CONNECTION_STATES = [
  'connected',
  'qr_required',
  'disconnected',
  'error',
] as const;
export type ZaloConnectionState = (typeof ZALO_CONNECTION_STATES)[number];

export const ZALO_ERROR_CODES = [
  'GROUP_NOT_FOUND',
  'AMBIGUOUS_GROUP',
  'NOT_LOGGED_IN',
  'SEND_FAILED',
  'BROWSER_ERROR',
] as const;
export type ZaloErrorCode = (typeof ZALO_ERROR_CODES)[number];

export const EXCEL_MODES = ['single_sheet', 'multi_sheet'] as const;
export type ExcelMode = (typeof EXCEL_MODES)[number];

export interface ClassConfig {
  id: number;
  name: string;
  zalo_group_name: string;
  default_end_time: string;
  grace_minutes: number;
  require_approval: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ClassInput {
  name: string;
  zalo_group_name: string;
  default_end_time: string;
  grace_minutes?: number;
  require_approval?: boolean;
  active?: boolean;
}

export type ClassUpdateInput = Partial<ClassInput>;

export interface Lesson {
  id: number;
  class_id: number;
  class_name?: string;
  zalo_group_name?: string;
  lesson_date: string;
  slot_index: number;
  topic: string;
  homework: string;
  notes: string;
  end_time: string;
  scheduled_send_at: string;
  custom_message: string | null;
  rendered_message: string;
  status: LessonStatus;
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
  source_sheet: string | null;
  source_row: number | null;
  last_send_mode?: ZaloMode | null;
  last_send_dry_run?: boolean;
  created_at: string;
  updated_at: string;
}

export interface MessageTemplate {
  id: number;
  class_id: number | null;
  name: string;
  body: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ExcelColumnMapping {
  class_name?: string;
  lesson_date: string;
  slot_index?: string;
  topic: string;
  homework?: string;
  notes?: string;
  end_time?: string;
}

export interface ExcelMappingPreset {
  id: number;
  name: string;
  mode: ExcelMode;
  sheet_name: string | null;
  header_row: number;
  column_mapping: ExcelColumnMapping;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface SendLog {
  id: number;
  lesson_id: number | null;
  class_id: number | null;
  zalo_group_name: string;
  message: string;
  mode: ZaloMode;
  dry_run: boolean;
  is_test: boolean;
  status: 'sent' | 'failed';
  error_code: ZaloErrorCode | null;
  error_message: string | null;
  screenshot_path: string | null;
  created_at: string;
}

export interface ZaloSessionStatus {
  mode: ZaloMode;
  state: ZaloConnectionState;
  message: string;
  account_name?: string | null;
  updated_at: string;
}

export interface ZaloSendInput {
  groupName: string;
  message: string;
  lessonId?: number | null;
  classId?: number | null;
}

export interface ZaloTestSendInput {
  groupName: string;
  message: string;
  classId?: number | null;
}

export interface ZaloSendResult {
  ok: boolean;
  mode: ZaloMode;
  dry_run: boolean;
  matched_group?: string | null;
  error_code?: ZaloErrorCode | null;
  error_message?: string | null;
  screenshot_path?: string | null;
  sent_at?: string | null;
}

export interface ZaloQrResult {
  state: ZaloConnectionState;
  qr_data_url: string | null;
  message: string;
  updated_at: string;
}

export interface ZaloSender {
  sendMessage(input: ZaloSendInput): Promise<ZaloSendResult>;
  getSessionStatus(): Promise<ZaloSessionStatus>;
  getQrCode(): Promise<ZaloQrResult>;
  testSend(input: ZaloTestSendInput): Promise<ZaloSendResult>;
  openLoginWindow?(): Promise<{ ok: boolean; message: string }>;
  close?(): Promise<void>;
}

export interface HealthResponse {
  ok: boolean;
  timezone: string;
  zalo_mode: ZaloMode;
  desktop_mode?: boolean;
  timestamp: string;
}

export interface AuthUser {
  username: string;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
  details?: unknown;
}

export interface SystemDataSummary {
  classes: number;
  lessons: number;
  completedLessons: number;
  pendingLessons: number;
  templates: number;
  presets: number;
  logs: number;
}

export interface SystemResetResult {
  ok: true;
  cleared: {
    classes: number;
    lessons: number;
    templates: number;
    presets: number;
    logs: number;
    screenshots: number;
    zaloProfileCleared: boolean;
  };
}

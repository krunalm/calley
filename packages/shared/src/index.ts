// @calley/shared — Shared schemas, types, and constants
// This package is the single source of truth for data validation
// and TypeScript types used across the frontend and backend.

// ─── Schemas ────────────────────────────────────────────────────────

// Common
export {
  cuid2Pattern,
  cuid2Schema,
  dateRangeSchema,
  datetimeSchema,
  editScopeSchema,
  hexColorPattern,
  hexColorSchema,
  isSupportedRange,
  MAX_QUERY_RANGE_DAYS,
  paginationSchema,
  timezoneSchema,
  visibilitySchema,
} from './schemas/common.schema.js';

// Auth
export {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  updateProfileSchema,
} from './schemas/auth.schema.js';

// Events
export {
  createEventSchema,
  eventIdParamSchema,
  eventScopeQuerySchema,
  listEventsQuerySchema,
  updateEventSchema,
} from './schemas/event.schema.js';

// Tasks
export {
  bulkCompleteTasksSchema,
  bulkDeleteTasksSchema,
  createTaskSchema,
  listTasksQuerySchema,
  MAX_REORDER_IDS,
  reorderTasksSchema,
  taskIdParamSchema,
  taskPrioritySchema,
  taskScopeQuerySchema,
  taskStatusSchema,
  updateTaskSchema,
} from './schemas/task.schema.js';

// Categories
export {
  categoryIdParamSchema,
  createCategorySchema,
  updateCategorySchema,
} from './schemas/category.schema.js';

// Reminders
export {
  createReminderSchema,
  listRemindersQuerySchema,
  reminderIdParamSchema,
  reminderItemTypeSchema,
  reminderMethodSchema,
} from './schemas/reminder.schema.js';

// Push Subscriptions
export {
  createPushSubscriptionSchema,
  pushSubscriptionIdParamSchema,
} from './schemas/push-subscription.schema.js';

// Search
export { searchQuerySchema } from './schemas/search.schema.js';

// ─── Types ──────────────────────────────────────────────────────────

export type {
  ApiErrorResponse,
  AuditLog,
  BulkCompleteTasksInput,
  BulkDeleteTasksInput,
  CalendarCategory,
  ChangePasswordInput,
  CreateCategoryInput,
  CreateEventInput,
  CreatePushSubscriptionInput,
  CreateReminderInput,
  CreateTaskInput,
  DateRangeInput,
  DeleteAccountInput,
  EditScope,
  Event,
  EventScopeQuery,
  ForgotPasswordInput,
  ListEventsQuery,
  ListRemindersQuery,
  ListTasksQuery,
  LoginInput,
  OAuthAccount,
  PaginationInput,
  PushSubscription,
  Reminder,
  ReorderTasksInput,
  ResetPasswordInput,
  SearchQuery,
  SearchResults,
  Session,
  SignupInput,
  Task,
  TaskScopeQuery,
  UpdateCategoryInput,
  UpdateEventInput,
  UpdateProfileInput,
  UpdateTaskInput,
  User,
  Visibility,
} from './types/index.js';

// ─── Constants ──────────────────────────────────────────────────────

export {
  CATEGORY_COLORS,
  DEFAULT_CATEGORY_COLOR,
  MAX_CATEGORIES_PER_USER,
  MAX_RECURRENCE_INSTANCES,
  RECURRENCE_PRESETS,
  REMINDER_PRESETS,
} from './constants/colors.js';
export type { TaskPriority } from './constants/priorities.js';
export { PRIORITY_LABELS, PRIORITY_ORDER, TASK_PRIORITIES } from './constants/priorities.js';
export type { TaskStatus, VisibilityOption } from './constants/statuses.js';
export {
  STATUS_LABELS,
  TASK_STATUSES,
  VISIBILITY_LABELS,
  VISIBILITY_OPTIONS,
} from './constants/statuses.js';

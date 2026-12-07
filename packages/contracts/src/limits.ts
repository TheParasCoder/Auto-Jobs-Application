// Size limits shared by the schemas, the API and the UI. Plain numbers, no imports.

// --- Transport -----------------------------------------------------------------------------
export const MAX_JSON_BODY_BYTES = 256 * 1024;
export const DEFAULT_MAX_CV_BYTES = 10 * 1024 * 1024;
/** Name of the single file part of the multipart CV upload. */
export const RESUME_UPLOAD_FIELD = 'file';

// --- Pagination ----------------------------------------------------------------------------
export const PAGE_LIMIT_MIN = 1;
export const PAGE_LIMIT_MAX = 100;
export const PAGE_LIMIT_DEFAULT = 25;
export const MAX_CURSOR_LENGTH = 512;

// --- Headers and tokens --------------------------------------------------------------------
export const IDEMPOTENCY_KEY_MIN_LENGTH = 16;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const AUTH_STATE_MIN_LENGTH = 16;
export const AUTH_STATE_MAX_LENGTH = 128;
export const PKCE_CHALLENGE_LENGTH = 43;
export const PKCE_VERIFIER_MIN_LENGTH = 43;
export const PKCE_VERIFIER_MAX_LENGTH = 128;
export const MAX_TOKEN_LENGTH = 256;
export const DEV_ACCESS_CODE_MIN_LENGTH = 16;

// --- Generic strings -----------------------------------------------------------------------
export const MAX_ID_LENGTH = 128;
export const MAX_CODE_LENGTH = 64;
export const MAX_SHORT_TEXT = 120;
export const MAX_LINE_TEXT = 300;
export const MAX_MEDIUM_TEXT = 1_000;
export const MAX_LONG_TEXT = 5_000;
export const MAX_URL_LENGTH = 2_048;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_PHONE_LENGTH = 40;
export const MAX_FILENAME_LENGTH = 255;
export const MAX_HOSTNAME_LENGTH = 253;
export const MAX_REVISION_LENGTH = 128;
export const MAX_MESSAGE_LENGTH = 500;

// --- Profile -------------------------------------------------------------------------------
export const MAX_EVIDENCE_TEXT = 300;
export const MAX_EVIDENCE_PER_FIELD = 10;
export const MAX_PROFILE_SUMMARY = 4_000;
export const MAX_ROLE_DESCRIPTION = 4_000;
export const MAX_PROFILE_LINKS = 20;
export const MAX_PROFILE_ROLES = 60;
export const MAX_PROFILE_SKILLS = 300;
export const MAX_ROLE_SKILLS = 60;
export const MAX_PROFILE_EDUCATION = 30;
export const MAX_PROFILE_CERTIFICATIONS = 60;
export const MAX_PROFILE_LANGUAGES = 30;
/** 80 years: the upper bound for any experience figure in months. */
export const MAX_EXPERIENCE_MONTHS = 960;
export const MAX_EXTRACTION_WARNINGS = 50;

// --- Preferences and answers ---------------------------------------------------------------
export const MAX_TARGET_TITLES = 20;
export const MAX_TARGET_LOCATIONS = 20;
export const MAX_EXCLUDE_ENTRIES = 100;
export const MAX_BOARD_IDS = 200;
export const DEFAULT_PER_RUN_CAP = 5;
export const DEFAULT_PER_DAY_CAP = 10;
export const MAX_PER_RUN_CAP = 50;
export const MAX_PER_DAY_CAP = 200;
export const RANKING_WEIGHT_TOTAL = 100;
export const MAX_MONEY_AMOUNT = 1_000_000_000_000;
export const MAX_NOTICE_DAYS = 730;
export const MAX_ANSWER_CONDITIONS = 500;
export const MAX_CUSTOM_ANSWER_TEXT = 5_000;
export const MAX_ANSWERS_PER_USER = 500;
export const MAX_QUESTIONNAIRE_ITEMS = 200;

// --- Forms ---------------------------------------------------------------------------------
export const MAX_FORM_QUESTIONS = 200;
export const MAX_QUESTION_LABEL = 500;
export const MAX_QUESTION_OPTIONS = 300;
export const MAX_OPTION_TEXT = 300;
export const MAX_ANSWER_VALUE_TEXT = 20_000;
export const MAX_MULTI_SELECT_VALUES = 100;
export const MAX_QUESTION_MAX_LENGTH = 100_000;

// --- Jobs and search -----------------------------------------------------------------------
export const MAX_JOB_TITLE = 300;
export const MAX_COMPANY_NAME = 200;
export const MAX_LOCATION_TEXT = 300;
export const MAX_DESCRIPTION_TEXT = 20_000;
export const MAX_JOB_SOURCES = 50;
export const MAX_MATCH_LIST = 100;
export const MAX_EXPLANATION_TEXT = 500;
export const MAX_COVERAGE_ENTRIES = 500;
export const MAX_PORTAL_INSTRUCTIONS = 20;

// --- Applications and runs -----------------------------------------------------------------
export const MAX_RUN_APPLICATIONS = 50;
export const MAX_PREVIEW_APPLICATIONS = 200;
export const MAX_BLOCKERS = 50;
export const MAX_CONSENT_TEXT = 8_000;
export const MAX_CHECKLIST_ITEMS = 30;
export const MAX_EVENT_DETAIL_KEYS = 30;
export const MAX_RECEIPT_SUMMARY_KEYS = 30;
/** The candidate's optional note with an outcome ("Recruiter called, interview on Monday"). */
export const MAX_OUTCOME_NOTE = 500;
/** Jobs one `applicationsPrepareBatch` call may name. */
export const MAX_PREPARE_BATCH = 50;
/** Applications listed under "Follow up?" on Home (the total is counted separately). */
export const MAX_FOLLOW_UPS = 20;
/** Applications the guided queue returns at once. */
export const MAX_GUIDED_ITEMS = 50;

// --- Queue ---------------------------------------------------------------------------------
export const MAX_PURGE_KEYS = 1_000;
export const MAX_STORAGE_KEY_LENGTH = 512;

// --- Account export ------------------------------------------------------------------------
export const MAX_EXPORT_ROWS = 100_000;

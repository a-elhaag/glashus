export const FREE_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024 // 10 GB
export const FREE_MONTHLY_DOWNLOAD_CAP_BYTES = 10 * 1024 * 1024 * 1024 // 10 GB / month
export const SIGNED_URL_TTL_SECONDS = 60
export const EMBEDDING_DIMENSIONS = 768
export const TRASH_RETENTION_DAYS = 30
export const MAX_VERSIONS_PER_FILE = 20
export const VERSION_RETENTION_DAYS = 90
export const FASTCDC_TARGET_CHUNK_BYTES = 1024 * 1024 // ~1 MB
export const PACK_TARGET_BYTES = 16 * 1024 * 1024 // ~16 MB
export const MAX_EXPORT_FILES = 8
export const MAX_EXPORT_FILE_BYTES = 64 * 1024
export const MAX_EXPORT_BYTES = 256 * 1024
export const MAX_RESTORE_BYTES = 512 * 1024

export const PREVIEW_PDF_EXTENSIONS = ["docx", "xlsx", "pptx"] as const
export const PREVIEW_MAX_SOURCE_BYTES = 25 * 1024 * 1024 // 25 MB
export const PREVIEW_CONVERT_TIMEOUT_SECONDS = 60

export const SEARCH_DEFAULT_LIMIT = 20
export const SEARCH_MAX_LIMIT = 50
export const SEARCH_MAX_QUERY_LENGTH = 100
export const ZIP_EXPORT_TTL_SECONDS = 6 * 60 * 60 // time to fetch every file

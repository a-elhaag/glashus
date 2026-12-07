"use client"

import * as React from "react"
import {
  ActivityIcon,
  ArchiveIcon,
  BellIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloudIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileIcon,
  FileTextIcon,
  FlagIcon,
  FolderIcon,
  GlobeIcon,
  HardDriveIcon,
  ImageIcon,
  InfoIcon,
  KeyRoundIcon,
  LayoutGridIcon,
  LinkIcon,
  ListIcon,
  ListFilterIcon,
  LockIcon,
  LogOutIcon,
  MailIcon,
  MapPinIcon,
  MaximizeIcon,
  MessageSquareIcon,
  MinusIcon,
  MusicIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RectangleEllipsisIcon,
  RotateCwIcon,
  SearchIcon,
  SendIcon,
  Share2Icon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  TableIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
  UploadIcon,
  UserIcon,
  UsersIcon,
  VideoIcon,
  WaypointsIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { resolveBoardHref } from "@workspace/ui/lib/routes"

const ICONS: Record<string, typeof FileIcon> = {
  drive: HardDriveIcon,
  link: LinkIcon,
  graph: WaypointsIcon,
  clock: ClockIcon,
  trash: Trash2Icon,
  shield: ShieldCheckIcon,
  upload: UploadIcon,
  download: DownloadIcon,
  search: SearchIcon,
  share: Share2Icon,
  warn: TriangleAlertIcon,
  check: CheckIcon,
  x: XIcon,
  chevR: ChevronRightIcon,
  chevD: ChevronDownIcon,
  chevL: ChevronLeftIcon,
  plus: PlusIcon,
  minus: MinusIcon,
  eye: EyeIcon,
  lock: LockIcon,
  sparkle: SparkleIcon,
  chat: MessageSquareIcon,
  file: FileIcon,
  folder: FolderIcon,
  sliders: SlidersHorizontalIcon,
  bell: BellIcon,
  grid: LayoutGridIcon,
  list: ListIcon,
  zoomIn: ZoomInIcon,
  zoomOut: ZoomOutIcon,
  undo: Undo2Icon,
  copy: CopyIcon,
  more: EllipsisIcon,
  send: SendIcon,
  user: UserIcon,
  users: UsersIcon,
  play: PlayIcon,
  pause: PauseIcon,
  flag: FlagIcon,
  filter: ListFilterIcon,
  key: KeyRoundIcon,
  mail: MailIcon,
  image: ImageIcon,
  table: TableIcon,
  code: CodeIcon,
  archive: ArchiveIcon,
  music: MusicIcon,
  doc: FileTextIcon,
  rotate: RotateCwIcon,
  maximize: MaximizeIcon,
  globe: GlobeIcon,
  info: InfoIcon,
  logout: LogOutIcon,
  redact: RectangleEllipsisIcon,
  video: VideoIcon,
  cloud: CloudIcon,
  edit: PencilIcon,
  pin: MapPinIcon,
  pulse: ActivityIcon,
  external: ExternalLinkIcon,
}

export interface IconProps {
  glyph?: string
  size?: number | string
  className?: string
}

/** A rounded glass block. Keep in step with apps/web/app/icon.svg. */
export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="#fff"
      stroke="#fff"
      strokeWidth="2.6"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="9" fill="var(--accent)" stroke="none" />
      <g opacity="1">
        <path d="M16 6.5 24 11 16 15.5 8 11z" />
      </g>
      <g opacity="0.7">
        <path d="M7 15 14 19v6.5L7 21.5z" />
      </g>
      <g opacity="0.4">
        <path d="M25 15 18 19v6.5l7-4z" />
      </g>
    </svg>
  )
}

export function Icon({ glyph = "file", size = 24, className }: IconProps) {
  const Glyph = ICONS[glyph] ?? FileIcon
  return (
    <Glyph
      size={Number(size) || 24}
      strokeWidth={1.7}
      aria-hidden="true"
      className={className}
      style={{ flex: "none", display: "block" }}
    />
  )
}

export interface GlashusButtonProps {
  label?: string
  variant?: "primary" | "dark" | "secondary" | "ghost" | "danger"
  size?: "sm" | "md" | "lg"
  icon?: string
  href?: string
  iconOnly?: boolean | string
  onClick?: React.MouseEventHandler<HTMLElement>
  className?: string
  children?: React.ReactNode
  type?: "button" | "submit" | "reset"
  disabled?: boolean
  style?: React.CSSProperties
  title?: string
  "aria-label"?: string
  "aria-expanded"?: boolean
  "aria-haspopup"?: React.AriaAttributes["aria-haspopup"]
  "aria-controls"?: string
  "aria-pressed"?: boolean
}

export function GlashusButton({
  label = "Button",
  variant = "secondary",
  size = "md",
  icon,
  href,
  iconOnly = false,
  onClick,
  className,
  children,
  type = "button",
  disabled,
  style,
  title,
  "aria-label": ariaLabel,
  "aria-expanded": ariaExpanded,
  "aria-haspopup": ariaHaspopup,
  "aria-controls": ariaControls,
  "aria-pressed": ariaPressed,
}: GlashusButtonProps) {
  const only = iconOnly === true || iconOnly === "true"
  const iconSize = size === "lg" ? 18 : size === "sm" ? 14 : 16
  const cls = [
    "btn",
    `btn-${size}`,
    `btn-${variant}`,
    only ? "btn-icon" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ")

  const content = (
    <>
      {icon ? <Icon glyph={icon} size={iconSize} /> : null}
      {!only ? (children ?? <span>{label}</span>) : null}
    </>
  )

  if (href) {
    return (
      <a
        href={resolveBoardHref(href)}
        className={cls}
        aria-label={ariaLabel ?? (only ? label : undefined)}
        aria-disabled={disabled || undefined}
        title={title}
        onClick={onClick}
        style={style}
      >
        {content}
      </a>
    )
  }

  return (
    <button
      type={type}
      className={cls}
      aria-label={ariaLabel ?? (only ? label : undefined)}
      aria-expanded={ariaExpanded}
      aria-haspopup={ariaHaspopup}
      aria-controls={ariaControls}
      aria-pressed={ariaPressed}
      title={title}
      onClick={onClick}
      disabled={disabled}
      style={style}
    >
      {content}
    </button>
  )
}

export { GlashusButton as Button }

export interface ChipProps {
  label?: string
  tone?: "neutral" | "accent" | "dark" | "clear"
  icon?: string
  className?: string
  children?: React.ReactNode
  style?: React.CSSProperties
}

export function Chip({
  label = "Label",
  tone = "neutral",
  icon,
  className,
  children,
  style,
}: ChipProps) {
  const cls = ["chip", `chip-${tone}`, className ?? ""].filter(Boolean).join(" ")
  return (
    <span className={cls} style={style}>
      {icon ? <Icon glyph={icon} size={12} /> : <span className="dot" aria-hidden="true" />}
      {children ?? label}
    </span>
  )
}

export interface FileTileProps {
  ext?: string
  tone?: 0 | 1 | 2 | "0" | "1" | "2" | number
  size?: number | string
  className?: string
  style?: React.CSSProperties
}

export function FileTile({
  ext = "PDF",
  tone = 0,
  size = 36,
  className,
  style,
}: FileTileProps) {
  const px = Number(size) || 36
  const cls = ["ftile", `ft-${tone}`, className ?? ""].filter(Boolean).join(" ")
  return (
    <div className={cls} style={{ width: px, height: px, ...style }}>
      {ext}
    </div>
  )
}

export interface SegProps {
  options?: string | string[]
  value?: string
  defaultValue?: string
  onChange?: (val: string) => void
  className?: string
  "aria-label"?: string
  style?: React.CSSProperties
}

export function Seg({
  options = "One|Two|Three",
  value,
  defaultValue,
  onChange,
  className,
  "aria-label": ariaLabel = "Options",
  style,
}: SegProps) {
  const opts = React.useMemo(
    () => (Array.isArray(options) ? options : options.split("|")),
    [options]
  )
  const [internal, setInternal] = React.useState<string>(
    defaultValue ?? value ?? opts[0] ?? ""
  )
  const isControlled = value !== undefined && onChange !== undefined
  const current = isControlled ? value : internal
  const groupRef = React.useRef<HTMLDivElement>(null)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      e.key !== "ArrowLeft" &&
      e.key !== "ArrowRight" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return
    }
    const buttons = Array.from(
      groupRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []
    )
    if (buttons.length === 0) return
    const currentIndex = buttons.indexOf(
      document.activeElement as HTMLButtonElement
    )
    if (currentIndex === -1) return
    e.preventDefault()
    const nextIndex =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? buttons.length - 1
          : e.key === "ArrowRight"
            ? (currentIndex + 1) % buttons.length
            : (currentIndex - 1 + buttons.length) % buttons.length
    buttons[nextIndex]?.focus()
  }

  return (
    <div
      ref={groupRef}
      className={["seg", className ?? ""].filter(Boolean).join(" ")}
      role="group"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      style={style}
    >
      {opts.map((opt) => {
        const active = opt === current
        return (
          <button
            key={opt}
            type="button"
            aria-pressed={active}
            className={active ? "on" : undefined}
            onClick={() => {
              if (!isControlled) setInternal(opt)
              onChange?.(opt)
            }}
          >
            {opt}
          </button>
        )
      })}
    </div>
  )
}

export interface GlashusSwitchProps {
  label?: string
  sub?: string
  on?: boolean | string
  defaultOn?: boolean | string
  onChange?: (on: boolean) => void
  className?: string
  style?: React.CSSProperties
}

export function GlashusSwitch({
  label = "Setting",
  sub = "",
  on,
  defaultOn,
  onChange,
  className,
  style,
}: GlashusSwitchProps) {
  const labelId = React.useId()
  const subId = React.useId()
  const init =
    on === true || on === "true" || defaultOn === true || defaultOn === "true"
  const [internalOn, setInternalOn] = React.useState<boolean>(init)
  const isControlled = typeof on === "boolean" && onChange !== undefined
  const checked = isControlled ? on : internalOn

  return (
    <div
      className={["row", className ?? ""].filter(Boolean).join(" ")}
      style={style}
    >
      <div className="grow">
        <div id={labelId} className="sm m">
          {label}
        </div>
        {sub ? (
          <div id={subId} className="xs muted">
            {sub}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={sub ? subId : undefined}
        className={`sw${checked ? " on" : ""}`}
        onClick={() => {
          const next = !checked
          if (!isControlled) setInternalOn(next)
          onChange?.(next)
        }}
      />
    </div>
  )
}

export { GlashusSwitch as Switch }

export interface FieldProps {
  label?: string
  placeholder?: string
  value?: string
  defaultValue?: string
  type?: string
  note?: string
  onChange?: React.ChangeEventHandler<HTMLInputElement>
  className?: string
  id?: string
  name?: string
  autoComplete?: string
  required?: boolean
  spellCheck?: boolean
  enterKeyHint?: React.HTMLAttributes<HTMLInputElement>["enterKeyHint"]
  minLength?: number
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"]
  maxLength?: number
  "aria-invalid"?: boolean
  style?: React.CSSProperties
}

export function Field({
  label = "Label",
  placeholder = "",
  value,
  defaultValue,
  type = "text",
  note = "",
  onChange,
  className,
  id,
  name,
  autoComplete,
  required,
  spellCheck,
  enterKeyHint,
  minLength,
  inputMode,
  maxLength,
  "aria-invalid": ariaInvalid,
  style,
}: FieldProps) {
  const generatedId = React.useId()
  const inputId = id ?? generatedId
  const noteId = `${inputId}-note`
  const isControlled = value !== undefined && onChange !== undefined

  return (
    <div
      className={["field", className ?? ""].filter(Boolean).join(" ")}
      style={style}
    >
      <label htmlFor={inputId} className="xs b">
        {label}
      </label>
      <input
        id={inputId}
        name={name ?? inputId}
        className="input"
        type={type}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        spellCheck={spellCheck}
        enterKeyHint={enterKeyHint}
        minLength={minLength}
        inputMode={inputMode}
        maxLength={maxLength}
        aria-invalid={ariaInvalid}
        aria-describedby={note ? noteId : undefined}
        {...(isControlled
          ? { value, onChange }
          : { defaultValue: value ?? defaultValue ?? "", onChange })}
      />
      {note ? (
        <span id={noteId} className="xs muted">
          {note}
        </span>
      ) : null}
    </div>
  )
}

type SidebarItem =
  | { t: "label"; label: string }
  | {
      t?: undefined
      k: string
      g: string
      label: string
      href: string
      count?: string
    }

const SIDEBAR_ITEMS: SidebarItem[] = [
  { t: "label", label: "Library" },
  { k: "drive", g: "drive", label: "Drive", href: "Main.dc.html" },
  { k: "folders", g: "folder", label: "Folders", href: "Folder.dc.html" },
  { k: "trash", g: "trash", label: "Trash", href: "Trash.dc.html" },
  { k: "notifications", g: "bell", label: "Notifications", href: "/notifications" },
  { t: "label", label: "Exposure" },
  {
    k: "shared",
    g: "link",
    label: "Shared by me",
    href: "Shared.dc.html",
  },
  { k: "exposure", g: "graph", label: "Exposure map", href: "Exposure.dc.html" },
  { k: "scan", g: "shield", label: "Virus scan", href: "Scan.dc.html" },
  { k: "canaries", g: "flag", label: "Canaries", href: "Canaries.dc.html" },
  { k: "activity", g: "pulse", label: "Activity", href: "Activity.dc.html" },
]

export interface SidebarProps {
  active?: string
  className?: string
  storageText?: string
  storagePercent?: number
  sharedCount?: number
  noticeCount?: number
  userEmail?: string | null
  onSignOut?: () => void
}

export function Sidebar({
  active = "drive",
  className,
  storageText = "0 B of 10 GB",
  storagePercent = 0,
  sharedCount,
  noticeCount,
  userEmail,
  onSignOut,
}: SidebarProps) {
  return (
    <nav
      aria-label="Primary"
      className={["glass", className ?? ""].filter(Boolean).join(" ")}
      style={{
        width: 248,
        borderRadius: 22,
        padding: "22px 12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <a
        href={resolveBoardHref("Main.dc.html")}
        className="row"
        style={{ padding: "0 10px 14px", gap: 10 }}
      >
        <BrandMark />
        <span
          style={{
            fontSize: 17,
            fontWeight: 600,
            letterSpacing: "-0.02em",
          }}
        >
          Glashus
        </span>
      </a>

      {SIDEBAR_ITEMS.map((item, idx) =>
        item.t === "label" ? (
          <div key={`lbl-${idx}`} className="navlabel">
            {item.label}
          </div>
        ) : (
          <a
            key={item.k}
            href={resolveBoardHref(item.href)}
            className={`nav${item.k === active ? " on" : ""}`}
            aria-current={item.k === active ? "page" : undefined}
          >
            <Icon glyph={item.g} size={16} />
            <span className="grow">{item.label}</span>
            {item.k === "notifications" && noticeCount ? (
              <span className="chip chip-accent">{noticeCount}</span>
            ) : item.k === "shared" && sharedCount !== undefined && sharedCount > 0 ? (
              <span className="xs muted">{sharedCount}</span>
            ) : item.count ? (
              <span className="xs muted">{item.count}</span>
            ) : null}
          </a>
        )
      )}

      <div
        style={{
          marginTop: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          paddingTop: 12,
        }}
      >
        <a
          href={resolveBoardHref("Settings.dc.html")}
          className={`nav${active === "settings" ? " on" : ""}`}
          aria-current={active === "settings" ? "page" : undefined}
        >
          <Icon glyph="sliders" size={16} />
          <span className="grow">Settings</span>
        </a>
        {onSignOut ? (
          <button
            type="button"
            className="nav"
            onClick={onSignOut}
            style={{
              border: 0,
              background: "transparent",
              textAlign: "left",
              width: "100%",
              cursor: "pointer",
            }}
          >
            <Icon glyph="logout" size={16} />
            <span className="grow ell">{userEmail || "Sign out"}</span>
          </button>
        ) : null}
        <div
          className="glass-soft"
          style={{
            borderRadius: 14,
            padding: 14,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div className="row between xs muted">
            <span>Storage</span>
            <span>{storageText}</span>
          </div>
          <div
            className="bar"
            role="progressbar"
            aria-label="Storage used"
            aria-valuenow={Math.round(Math.min(100, Math.max(0, storagePercent)))}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <i style={{ width: `${Math.min(100, Math.max(0, storagePercent))}%` }} />
          </div>
        </div>
      </div>
    </nav>
  )
}

export interface PageHeadProps {
  title?: string
  sub?: string
  cta?: string
  ctaIcon?: string
  ctaHref?: string
  onCtaClick?: React.MouseEventHandler<HTMLElement>
  searchValue?: string
  onSearchChange?: (value: string) => void
  /** Extra controls, on the same line as search. */
  actions?: React.ReactNode
}

export function PageHead({
  title = "Title",
  sub = "",
  cta = "Upload",
  ctaIcon = "upload",
  ctaHref,
  onCtaClick,
  searchValue,
  onSearchChange,
  actions,
}: PageHeadProps) {
  const searchId = React.useId()
  const hasCta = cta !== "none"
  const resolvedCtaHref =
    ctaHref ??
    (onCtaClick
      ? undefined
      : cta === "Upload"
        ? "Upload.dc.html"
        : cta === "New link"
          ? "Share.dc.html"
          : undefined)

  return (
    <header className="row wrap between" style={{ gap: 16 }}>
      <div className="col" style={{ gap: 4 }}>
        <h1 className="h1">{title}</h1>
        {sub ? (
          <p className="p muted" style={{ margin: 0 }}>
            {sub}
          </p>
        ) : null}
      </div>
      <div className="row wrap">
        {actions}
        <label
          htmlFor={searchId}
          className="glass row searchbox"
          style={{
            width: 300,
            maxWidth: "100%",
            height: 40,
            padding: "0 12px",
            borderRadius: 10,
            color: "var(--ink3)",
            fontSize: 14,
            gap: 8,
          }}
        >
          <Icon glyph="search" size={15} />
          <span className="visually-hidden">Search or run a command</span>
          <input
            id={searchId}
            type="text"
            placeholder="Search or run a command"
            {...(onSearchChange
              ? {
                  value: searchValue ?? "",
                  onChange: (e) => onSearchChange(e.target.value),
                }
              : { defaultValue: searchValue ?? "" })}
            style={{
              flex: 1,
              minWidth: 0,
              border: 0,
              outline: "none",
              background: "transparent",
              fontSize: 14,
              color: "var(--ink)",
            }}
          />
          <span className="kbd" aria-hidden="true">
            ⌘K
          </span>
        </label>
        {hasCta ? (
          <GlashusButton
            label={cta}
            variant="dark"
            size="md"
            icon={ctaIcon}
            href={resolvedCtaHref}
            onClick={onCtaClick}
          />
        ) : null}
      </div>
    </header>
  )
}

export { resolveBoardHref }

"use client"

import type React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronLeft, ChevronRight, LifeBuoy, LogOut, Plus, Zap } from "lucide-react"
import { cn } from "@/lib/utils"
import { ThemeToggle } from "@/components/theme-toggle"
import type { InstagramAccount } from "@/hooks/use-instagram-session"

const NAV = [
  { href: "/dashboard", label: "Home", icon: "/icons/home.svg" },
  { href: "/dashboard/automations", label: "Auto replies", icon: "/icons/journal.svg" },
  { href: "/dashboard/inbox", label: "Conversations", icon: "/icons/chat.svg" },
  { href: "/dashboard/ice-breakers", label: "Conversation starters", icon: "/icons/squads.svg" },
  { href: "/dashboard/analytics", label: "Insights", icon: "/icons/analytics.svg" },
]

interface SidebarProps extends React.HTMLAttributes<HTMLDivElement> {
  username?: string
  profilePic?: string | null
  onLogout?: () => void
  onNavigate?: () => void
  collapsed?: boolean
  onToggle?: () => void
  accounts?: InstagramAccount[]
  activeAccountId?: string | null
  onSwitchAccount?: (id: string) => void
  onConnectAnother?: () => void
}

export function Sidebar({
  className,
  username = "creator",
  profilePic,
  onLogout,
  onNavigate,
  collapsed = false,
  onToggle,
  accounts = [],
  activeAccountId,
  onSwitchAccount,
  onConnectAnother,
  ...props
}: SidebarProps) {
  const pathname = usePathname()

  const itemClass = (active: boolean) => cn(
    "relative flex h-10 items-center rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
    collapsed ? "justify-center px-0" : "gap-3 px-3",
    active ? "bg-sidebar-accent text-sidebar-foreground" : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
  )

  const handleAccountChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (e.target.value === "__connect__") {
      onConnectAnother?.()
      return
    }
    onSwitchAccount?.(e.target.value)
  }

  return (
    <aside className={cn("flex flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground", className)} {...props}>
      <div className={cn("flex h-16 items-center border-b border-sidebar-border", collapsed ? "justify-center" : "px-3")}>
        <Link href="/dashboard" onClick={onNavigate} aria-label="insta-p8 home" className={cn("flex items-center gap-2.5 rounded-lg", !collapsed && "px-2")}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground"><Zap className="size-4" /></span>
          {!collapsed && <span className="text-sm font-semibold tracking-tight">insta-p8</span>}
        </Link>
        {!collapsed && onToggle && <button onClick={onToggle} aria-label="Collapse sidebar" title="Collapse sidebar" className="ml-auto flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"><ChevronLeft className="size-4" /></button>}
      </div>

      {collapsed && onToggle && <div className="px-3 pt-3"><button onClick={onToggle} aria-label="Expand sidebar" title="Expand sidebar" className="flex size-10 w-full items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"><ChevronRight className="size-4" /></button></div>}

      {!collapsed && accounts.length > 0 && (
        <div className="px-3 pt-3">
          <label htmlFor="ig-account-switch" className="mb-1.5 block px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Akun Instagram
          </label>
          <div className="relative">
            <select
              id="ig-account-switch"
              value={activeAccountId ?? ""}
              onChange={handleAccountChange}
              className="w-full appearance-none rounded-lg border border-sidebar-border bg-sidebar px-2.5 py-2 pr-7 text-xs font-medium text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              {accounts.map(account => (
                <option key={account.id} value={account.id}>
                  @{account.username}
                </option>
              ))}
              <option value="__connect__">+ Hubungkan akun lain</option>
            </select>
          </div>
        </div>
      )}

      <nav className="flex-1 space-y-1 px-3 py-3" aria-label="Dashboard navigation">
        {NAV.map(item => {
          const active = pathname === item.href
          return <Link key={item.href} href={item.href} onClick={onNavigate} aria-current={active ? "page" : undefined} aria-label={collapsed ? item.label : undefined} title={collapsed ? item.label : undefined} className={itemClass(active)}>
            <img src={item.icon} alt="" className={cn("size-4 shrink-0 dark:invert", active && item.href === "/dashboard" && "dark:invert-0")} />
            {!collapsed && <span className="truncate">{item.label}</span>}
          </Link>
        })}

        <div className="my-3 h-px bg-sidebar-border" />

        <Link href="/dashboard/settings" onClick={onNavigate} aria-current={pathname === "/dashboard/settings" ? "page" : undefined} aria-label={collapsed ? "Preferences" : undefined} title={collapsed ? "Preferences" : undefined} className={itemClass(pathname === "/dashboard/settings")}>
          <img src="/icons/profile.svg" alt="" className="size-4 shrink-0 dark:invert" />
          {!collapsed && <span>Preferences</span>}
        </Link>
        {collapsed && (
          <button onClick={onConnectAnother} aria-label="Connect another account" title="Connect another account" className={itemClass(false)}>
            <Plus className="size-4 shrink-0" />
          </button>
        )}
        <a href="https://t.me/instagramautomationp8" target="_blank" rel="noopener noreferrer" aria-label={collapsed ? "Help and support" : undefined} title={collapsed ? "Help and support" : undefined} className={itemClass(false)}>
          <LifeBuoy className="size-4 shrink-0" />
          {!collapsed && <span>Help and support</span>}
        </a>
      </nav>

      <div className="border-t border-sidebar-border p-3">
        {!collapsed && <div className="mb-3 flex items-center justify-between px-1"><span className="text-xs text-muted-foreground">Appearance</span><ThemeToggle className="h-7 w-14" /></div>}
        <div className={cn("flex items-center rounded-lg bg-sidebar-accent p-2", collapsed ? "justify-center" : "gap-2.5")}>
          <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sidebar-primary text-xs font-semibold text-sidebar-primary-foreground">
            {profilePic ? <img src={profilePic} alt={username} className="size-full object-cover" /> : username.charAt(0).toUpperCase()}
          </div>
          {!collapsed && <><div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">@{username}</p><p className="mt-0.5 text-[11px] text-muted-foreground">Instagram connected</p></div><button onClick={onLogout} aria-label="Log out" title="Log out" className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar hover:text-destructive"><LogOut className="size-4" /></button></>}
        </div>
      </div>
    </aside>
  )
}

"use client"

import { useState, useEffect, useCallback } from "react"
import { useSearchParams, useRouter } from "next/navigation"

export interface InstagramAccount {
  id: string
  username: string
  profilePic: string | null
}

const ACCOUNTS_KEY = "ig_accounts"
const ACTIVE_KEY = "ig_active_account_id"
const SWITCH_EVENT = "ig-account-switch"
const ACCOUNTS_UPDATED_EVENT = "ig-accounts-updated"

function loadAccounts(): InstagramAccount[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed
    }
  } catch {
    // ignore malformed storage
  }

  // Migrate legacy single-account storage from before multi-account support.
  const legacyId = localStorage.getItem("ig_user_id")
  const legacyName = localStorage.getItem("ig_username")
  if (legacyId && legacyName) {
    return [
      {
        id: legacyId,
        username: legacyName,
        profilePic: localStorage.getItem("ig_profile_pic"),
      },
    ]
  }

  return []
}

function saveAccounts(accounts: InstagramAccount[]) {
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts))
  window.dispatchEvent(new CustomEvent(ACCOUNTS_UPDATED_EVENT))
}

// Merge newly-approved accounts into the existing list, replacing any
// entry that shares an id (e.g. a reconnect with a refreshed profile pic).
function mergeAccounts(existing: InstagramAccount[], incoming: InstagramAccount[]): InstagramAccount[] {
  const merged = [...existing]
  for (const account of incoming) {
    const idx = merged.findIndex((a) => a.id === account.id)
    if (idx >= 0) {
      merged[idx] = account
    } else {
      merged.push(account)
    }
  }
  return merged
}

export function useInstagramSession() {
  const [accounts, setAccounts] = useState<InstagramAccount[]>([])
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  const searchParams = useSearchParams()
  const router = useRouter()

  useEffect(() => {
    const connected = searchParams.get("instagram_connected")
    const callbackUserId = searchParams.get("userId")
    const callbackUsername = searchParams.get("username")
    const callbackProfilePic = searchParams.get("profilePic")
    const callbackAccountsRaw = searchParams.get("accounts")

    let currentAccounts = loadAccounts()

    if (connected === "1" && callbackUserId && callbackUsername) {
      // Prefer the full "accounts" blob (every account approved in this
      // OAuth round-trip) when present — falls back to the single
      // userId/username pair for backward compatibility with older
      // deployments of the callback route.
      let incoming: InstagramAccount[] = [
        {
          id: callbackUserId,
          username: callbackUsername,
          profilePic: callbackProfilePic || null,
        },
      ]

      if (callbackAccountsRaw) {
        try {
          const parsed = JSON.parse(decodeURIComponent(callbackAccountsRaw))
          if (Array.isArray(parsed) && parsed.length > 0) {
            incoming = parsed
          }
        } catch {
          // fall back to the single-account pair above
        }
      }

      currentAccounts = mergeAccounts(currentAccounts, incoming)

      saveAccounts(currentAccounts)
      localStorage.setItem(ACTIVE_KEY, callbackUserId)

      setAccounts(currentAccounts)
      setActiveAccountId(callbackUserId)

      router.replace("/dashboard")
      setIsLoading(false)
      return
    }

    setAccounts(currentAccounts)

    const savedActive = localStorage.getItem(ACTIVE_KEY)
    const activeStillExists = currentAccounts.some(a => a.id === savedActive)

    if (savedActive && activeStillExists) {
      setActiveAccountId(savedActive)
    } else if (currentAccounts.length > 0) {
      localStorage.setItem(ACTIVE_KEY, currentAccounts[0].id)
      setActiveAccountId(currentAccounts[0].id)
    } else {
      setActiveAccountId(null)
    }

    setIsLoading(false)
  }, [searchParams, router])

  // Keep every component that uses this hook in sync when the active
  // account or the account list changes somewhere else in the tree
  // (e.g. the sidebar switcher vs. a dashboard page both call this hook
  // independently; they don't share React state, only localStorage).
  useEffect(() => {
    function handleSwitch(event: Event) {
      const id = (event as CustomEvent<string>).detail
      setActiveAccountId(id)
    }
    function handleAccountsUpdated() {
      setAccounts(loadAccounts())
    }

    window.addEventListener(SWITCH_EVENT, handleSwitch)
    window.addEventListener(ACCOUNTS_UPDATED_EVENT, handleAccountsUpdated)
    return () => {
      window.removeEventListener(SWITCH_EVENT, handleSwitch)
      window.removeEventListener(ACCOUNTS_UPDATED_EVENT, handleAccountsUpdated)
    }
  }, [])

  const switchAccount = useCallback((id: string) => {
    localStorage.setItem(ACTIVE_KEY, id)
    setActiveAccountId(id)
    window.dispatchEvent(new CustomEvent(SWITCH_EVENT, { detail: id }))
  }, [])

  const removeAccount = useCallback((id: string) => {
    const current = loadAccounts()
    const next = current.filter(a => a.id !== id)
    saveAccounts(next)
    setAccounts(next)

    const savedActive = localStorage.getItem(ACTIVE_KEY)
    if (savedActive === id) {
      const nextActiveId = next[0]?.id ?? null
      if (nextActiveId) {
        localStorage.setItem(ACTIVE_KEY, nextActiveId)
      } else {
        localStorage.removeItem(ACTIVE_KEY)
      }
      setActiveAccountId(nextActiveId)
      window.dispatchEvent(new CustomEvent(SWITCH_EVENT, { detail: nextActiveId }))
    }
  }, [])

  const connectAnotherAccount = useCallback(() => {
    window.location.href = "/api/instagram/login"
  }, [])

  const logout = useCallback(() => {
    localStorage.removeItem(ACCOUNTS_KEY)
    localStorage.removeItem(ACTIVE_KEY)
    // Clean up legacy keys from the single-account version too.
    localStorage.removeItem("ig_user_id")
    localStorage.removeItem("ig_username")
    localStorage.removeItem("ig_profile_pic")

    document.cookie = "insta_session=; Max-Age=0; path=/;"

    setAccounts([])
    setActiveAccountId(null)

    router.push("/")
  }, [router])

  const activeAccount = accounts.find(a => a.id === activeAccountId) || null

  return {
    // Kept for backward compatibility with every page that already
    // destructures these three fields from the hook.
    userId: activeAccount?.id ?? null,
    username: activeAccount?.username ?? null,
    profilePic: activeAccount?.profilePic ?? null,

    // New: multi-account support.
    accounts,
    activeAccountId,
    switchAccount,
    removeAccount,
    connectAnotherAccount,

    isLoading,
    logout,
  }
}

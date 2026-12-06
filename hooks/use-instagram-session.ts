"use client"

import { useState, useEffect } from "react"
import { useSearchParams, useRouter } from "next/navigation"

export function useInstagramSession() {
  const [username, setUsername] = useState<string | null>(null)
  const [userId, setUserId] = useState<string | null>(null)
  const [profilePic, setProfilePic] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  const searchParams = useSearchParams()
  const router = useRouter()

  useEffect(() => {
    const connected = searchParams.get("instagram_connected")
    const callbackUserId = searchParams.get("userId")
    const callbackUsername = searchParams.get("username")
    const callbackProfilePic = searchParams.get("profilePic")

    if (connected === "1" && callbackUserId && callbackUsername) {
      localStorage.setItem("ig_user_id", callbackUserId)
      localStorage.setItem("ig_username", callbackUsername)

      if (callbackProfilePic) {
        localStorage.setItem("ig_profile_pic", callbackProfilePic)
      }

      setUserId(callbackUserId)
      setUsername(callbackUsername)
      setProfilePic(callbackProfilePic)

      router.replace("/dashboard")
      setIsLoading(false)
      return
    }

    const savedId = localStorage.getItem("ig_user_id")
    const savedName = localStorage.getItem("ig_username")
    const savedProfilePic = localStorage.getItem("ig_profile_pic")

    if (savedId && savedName) {
      setUserId(savedId)
      setUsername(savedName)
      setProfilePic(savedProfilePic)
    }

    setIsLoading(false)
  }, [searchParams, router])

  const logout = () => {
    localStorage.removeItem("ig_user_id")
    localStorage.removeItem("ig_username")
    localStorage.removeItem("ig_profile_pic")

    document.cookie = "insta_session=; Max-Age=0; path=/;"

    setUsername(null)
    setUserId(null)
    setProfilePic(null)

    router.push("/")
  }

  return {
    userId,
    username,
    profilePic,
    isLoading,
    logout,
  }
}

import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseServerClient } from "@/lib/supabase-server"

const GRAPH_VERSION = "v26.0"
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`

function redirectWithError(request: NextRequest, message: string) {
  const url = new URL("/", request.url)
  url.searchParams.set("error", message)
  return NextResponse.redirect(url)
}

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams
    const code = params.get("code")
    const oauthError = params.get("error")
    const oauthErrorDescription = params.get("error_description")

    if (oauthError) {
      return redirectWithError(
        request,
        oauthErrorDescription || oauthError,
      )
    }

    if (!code) {
      return redirectWithError(request, "Missing authorization code")
    }

    const clientId = process.env.NEXT_PUBLIC_INSTAGRAM_APP_ID
    const clientSecret = process.env.INSTAGRAM_APP_SECRET
    const redirectUri = process.env.NEXT_PUBLIC_INSTAGRAM_REDIRECT_URI

    if (!clientId || !clientSecret || !redirectUri) {
      return redirectWithError(request, "Missing Meta OAuth environment variables")
    }

    // 1. Exchange authorization code for access token.
    const tokenParams = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code,
    })

    const tokenResponse = await fetch(
      `${GRAPH}/oauth/access_token?${tokenParams.toString()}`,
      { cache: "no-store" },
    )

    const tokenData = await tokenResponse.json()

    if (!tokenResponse.ok || tokenData.error || !tokenData.access_token) {
      console.error("[Instagram OAuth] Initial token exchange failed:", tokenData)
      return redirectWithError(
        request,
        tokenData.error?.message || "Unable to exchange authorization code",
      )
    }

    let userAccessToken: string = tokenData.access_token
    let expiresIn = Number(tokenData.expires_in) || 0

    // 2. Try exchanging for a longer-lived token.
    // If Meta rejects this exchange (e.g. SUAT token), continue with the original token.
    try {
      const exchangeParams = new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: clientId,
        client_secret: clientSecret,
        fb_exchange_token: userAccessToken,
      })

      const exchangeResponse = await fetch(
        `${GRAPH}/oauth/access_token?${exchangeParams.toString()}`,
        { cache: "no-store" },
      )

      const exchangeData = await exchangeResponse.json()

      if (
        exchangeResponse.ok &&
        !exchangeData.error &&
        exchangeData.access_token
      ) {
        userAccessToken = exchangeData.access_token
        expiresIn = Number(exchangeData.expires_in) || expiresIn
      } else {
        console.warn(
          "[Instagram OAuth] Long-lived token exchange unavailable; using initial token.",
          exchangeData.error?.message || "No exchange token returned",
        )
      }
    } catch (error) {
      console.warn(
        "[Instagram OAuth] Long-lived token exchange failed; using initial token.",
        error,
      )
    }

    // 3. Get Facebook Pages and connected Instagram professional accounts.
    const accountsUrl = new URL(`${GRAPH}/me/accounts`)
    accountsUrl.searchParams.set(
      "fields",
      "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}",
    )
    accountsUrl.searchParams.set("access_token", userAccessToken)

    const accountsResponse = await fetch(accountsUrl.toString(), {
      cache: "no-store",
    })

    const accountsData = await accountsResponse.json()

    if (!accountsResponse.ok || accountsData.error) {
      console.error("[Instagram OAuth] Page lookup failed:", accountsData.error)
      return redirectWithError(
        request,
        accountsData.error?.message || "Unable to retrieve Facebook Pages",
      )
    }

    const pages = Array.isArray(accountsData.data) ? accountsData.data : []

    const connectedPages = pages.filter(
      (page: any) =>
        page.id &&
        page.access_token &&
        page.instagram_business_account?.id,
    )

    if (connectedPages.length === 0) {
      return redirectWithError(
        request,
        "No Instagram professional account connected to an accessible Facebook Page. Check Meta permissions and asset assignments.",
      )
    }

    // Process EVERY connected Page/Instagram account the user approved in
    // the Meta consent screen — not just the first one. Previously this
    // route only ever read connectedPages[0], so approving multiple
    // accounts at once silently dropped every account after the first.
    const supabase = await getSupabaseServerClient()
    const savedAccounts: { instagramIdStr: string; username: string; profilePic: string | null }[] = []
    let firstError: string | null = null

    for (const page of connectedPages) {
      const instagramAccount = page.instagram_business_account

      const instagramIdStr = String(instagramAccount.id)
      const instagramIdNum = Number(instagramAccount.id)
      const username =
        instagramAccount.username ||
        instagramAccount.name ||
        `instagram_${instagramIdStr}`

      const profilePic = instagramAccount.profile_picture_url || null

      // 4. Subscribe this Instagram account to our app's webhook so Meta
      // actually starts delivering comment/message events for it. Without
      // this call, an account can have every permission granted and still
      // never trigger our webhook — Meta requires an explicit per-account
      // subscription on top of the user/asset permission grant. This is
      // done again on every (re)connect so it self-heals if it was ever
      // missed (as it was for accounts connected before this fix existed).
      try {
        // The "comments" field lives on the Instagram object, not the Page
        // object — subscribing with the Instagram Business Account id (using
        // the Page access token, which the IG account inherits permissions
        // from) is what actually turns on comment webhook delivery.
        const subscribeUrl = new URL(`${GRAPH}/${instagramAccount.id}/subscribed_apps`)
        subscribeUrl.searchParams.set("subscribed_fields", "comments,messages")
        subscribeUrl.searchParams.set("access_token", page.access_token)

        const subscribeResponse = await fetch(subscribeUrl.toString(), {
          method: "POST",
          cache: "no-store",
        })
        const subscribeData = await subscribeResponse.json()

        if (!subscribeResponse.ok || subscribeData.error || subscribeData.success !== true) {
          console.error(
            "[Instagram OAuth] Instagram webhook subscription failed:",
            subscribeData.error || subscribeData,
          )
        } else {
          console.log(
            `[Instagram OAuth] Instagram account ${instagramAccount.id} (${username}) subscribed to app webhook.`,
          )
        }
      } catch (error) {
        console.error("[Instagram OAuth] Instagram webhook subscription request failed:", error)
      }

      // 5. Save the Instagram Business Account and Page Access Token.
      const updates: Record<string, any> = {
        id: Number.isSafeInteger(instagramIdNum) ? instagramIdNum : instagramIdStr,
        username,
        business_account_id: Number.isSafeInteger(instagramIdNum)
          ? instagramIdNum
          : instagramIdStr,
        page_id: String(page.id),
        access_token: page.access_token,
        updated_at: new Date().toISOString(),
      }

      if (expiresIn > 0) {
        updates.token_expires_at = new Date(
          Date.now() + expiresIn * 1000,
        ).toISOString()
      } else {
        updates.token_expires_at = null
      }

      const { error: upsertError } = await supabase
        .from("users")
        .upsert(updates, { onConflict: "id" })

      if (upsertError) {
        console.error(`[Instagram OAuth] Supabase save failed for ${username}:`, upsertError)
        if (!firstError) {
          firstError = `DB Error: ${upsertError.message} (${upsertError.code || "no-code"})`
        }
        continue
      }

      savedAccounts.push({ instagramIdStr, username, profilePic })
    }

    if (savedAccounts.length === 0) {
      return redirectWithError(request, firstError || "Failed to save any connected account")
    }

    // 6. Redirect to dashboard. Pass EVERY saved account as a JSON blob
    // (not just the first) so the frontend's localStorage-based account
    // list (hooks/use-instagram-session.ts) picks up all of them — it
    // previously only ever read a single userId/username pair from the
    // query string, so approving several accounts at once left every
    // account after the first invisible in the sidebar switcher even
    // though they were all correctly saved to the database above.
    const primary = savedAccounts[0]
    const dashboardUrl = new URL("/dashboard", request.url)
    dashboardUrl.searchParams.set("instagram_connected", "1")
    dashboardUrl.searchParams.set("userId", primary.instagramIdStr)
    dashboardUrl.searchParams.set("username", primary.username)
    dashboardUrl.searchParams.set("accountsConnected", String(savedAccounts.length))
    dashboardUrl.searchParams.set(
      "accounts",
      encodeURIComponent(
        JSON.stringify(
          savedAccounts.map((a) => ({
            id: a.instagramIdStr,
            username: a.username,
            profilePic: a.profilePic,
          })),
        ),
      ),
    )

    if (primary.profilePic) {
      dashboardUrl.searchParams.set("profilePic", primary.profilePic)
    }

    const response = NextResponse.redirect(dashboardUrl)

    response.cookies.set(
      "insta_session",
      JSON.stringify({
        username: primary.username,
        userId: primary.instagramIdStr,
      }),
      {
        path: "/",
        maxAge: expiresIn > 0 ? expiresIn : 60 * 60 * 24 * 30,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        httpOnly: false,
      },
    )

    return response
  } catch (error: any) {
    console.error("[Instagram OAuth] Callback error:", error)
    return redirectWithError(
      request,
      error?.message || "Instagram login failed",
    )
  }
}

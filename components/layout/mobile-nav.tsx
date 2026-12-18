"use client"

import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet"
import { Button } from "@/components/ui/button"
import { Menu } from "lucide-react"
import { Sidebar } from "@/components/layout/sidebar"
import { useState } from "react"
import type { InstagramAccount } from "@/hooks/use-instagram-session"

export interface MobileNavProps {
    username?: string
    profilePic?: string | null
    onLogout?: () => void
    accounts?: InstagramAccount[]
    activeAccountId?: string | null
    onSwitchAccount?: (id: string) => void
    onConnectAnother?: () => void
}

export function MobileNav({ username, profilePic, onLogout, accounts, activeAccountId, onSwitchAccount, onConnectAnother }: MobileNavProps) {
    const [open, setOpen] = useState(false)

    return (
        <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden">
                    <Menu className="h-6 w-6" />
                </Button>
            </SheetTrigger>
            <SheetContent side="left" className="p-0 border-r border-sidebar-border bg-sidebar w-72">
                <Sidebar
                    className="h-full border-none bg-transparent"
                    username={username}
                    profilePic={profilePic}
                    onLogout={onLogout}
                    onNavigate={() => setOpen(false)}
                    accounts={accounts}
                    activeAccountId={activeAccountId}
                    onSwitchAccount={onSwitchAccount}
                    onConnectAnother={onConnectAnother}
                />
            </SheetContent>
        </Sheet>
    )
}

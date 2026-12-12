"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  requestMagicLink,
  requestPasswordReset,
  signInWithPassword,
  tryDemoAction,
  type LoginState,
} from "./actions";

export default function LoginPage() {
  const [pwState, pwAction, pwPending] = useActionState<LoginState, FormData>(
    signInWithPassword,
    null,
  );
  const [linkState, linkAction, linkPending] = useActionState<
    LoginState,
    FormData
  >(requestMagicLink, null);
  const [demoState, demoAction, demoPending] = useActionState<
    LoginState,
    FormData
  >(tryDemoAction, null);

  const [resetState, resetAction, resetPending] = useActionState<
    LoginState,
    FormData
  >(requestPasswordReset, null);

  // Show the message from whichever button was pressed last.
  const [last, setLast] = useState<"pw" | "link" | "demo" | "reset">("pw");
  const state = { pw: pwState, link: linkState, demo: demoState, reset: resetState }[last];
  const pending = pwPending || linkPending || demoPending || resetPending;

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Personal Growth AI OS</CardTitle>
          <CardDescription>
            Sign in with your password, or get a one-time magic link.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={pwAction} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
              />
            </div>

            <Button type="submit" disabled={pending} onClick={() => setLast("pw")}>
              {pwPending ? "Signing in…" : "Sign in"}
            </Button>
            <Button
              type="submit"
              variant="ghost"
              formAction={linkAction}
              disabled={pending}
              onClick={() => setLast("link")}
            >
              {linkPending ? "Sending…" : "Email me a magic link instead"}
            </Button>
            <Button
              type="submit"
              variant="link"
              size="sm"
              formAction={resetAction}
              disabled={pending}
              onClick={() => setLast("reset")}
            >
              {resetPending ? "Sending…" : "Forgot password? Email me a reset link"}
            </Button>
            <Button
              type="submit"
              variant="outline"
              formAction={demoAction}
              formNoValidate
              disabled={pending}
              onClick={() => setLast("demo")}
            >
              {demoPending ? "Entering demo…" : "Try the demo (read/write, resets daily)"}
            </Button>

            {state && (
              <p
                className={
                  state.ok
                    ? "text-sm text-muted-foreground"
                    : "text-sm text-destructive"
                }
                role="status"
              >
                {state.message}
              </p>
            )}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

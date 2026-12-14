"use client";

import { useActionState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { addNumberAction, refreshNumberAction, registerNumberAction, requestCodeAction, verifyNumberAction, type AutomationFormState } from "@/app/(app)/business/automations/actions";

type Props = {
  automationId: string;
  numberStep: string;
  phone: string;
  phoneNumberId: string | null;
  displayName: string;
  nameStatus: string | null;
  wabaSet: boolean;
};

function Result({ state }: { state: AutomationFormState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-muted-foreground" : "text-destructive"}`}>
      {state.message}
    </p>
  );
}

function StepForm({ action, id, children, submit }: { action: (p: AutomationFormState, f: FormData) => Promise<AutomationFormState>; id: string; children?: ReactNode; submit: string }) {
  const [state, run, pending] = useActionState<AutomationFormState, FormData>(action, null);
  return (
    <form action={run} className="flex flex-col gap-3">
      <input type="hidden" name="automationId" value={id} />
      {children}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Asking Meta…" : submit}
        </Button>
        <Result state={state} />
      </div>
    </form>
  );
}

const STEPS = ["Add the number", "Send the code", "Enter the code"] as const;
const stepIndex = (s: string) => (s === "none" ? 0 : s === "added" ? 1 : s === "code_sent" ? 2 : s === "verified" ? 2 : 3);

/** Puts the shop's own number on the platform's WhatsApp Business Account, one visible step at a time. */
export function NumberOnboarding({ automationId, numberStep, phone, phoneNumberId, displayName, nameStatus, wabaSet }: Props) {
  const at = stepIndex(numberStep);
  return (
    <div className="flex flex-col gap-4 text-sm">
      {!wabaSet && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
          <span className="font-mono">WHATSAPP_WABA_ID</span> is not set. Add your WhatsApp Business Account id (Meta → API Setup) to the environment to use this.
        </p>
      )}
      <ol className="flex flex-wrap gap-2 text-xs">
        {STEPS.map((s, i) => (
          <li key={s} className={`rounded-full border px-3 py-1 ${i < at ? "bg-muted text-muted-foreground line-through" : i === at ? "border-primary font-medium" : "text-muted-foreground"}`}>
            {i + 1}. {s}
          </li>
        ))}
        <li className={`rounded-full border px-3 py-1 ${at === 3 ? "border-primary font-medium" : "text-muted-foreground"}`}>4. Ready</li>
      </ol>

      {numberStep === "none" && (
        <StepForm action={addNumberAction} id={automationId} submit="Add the number to WhatsApp">
          <p className="text-muted-foreground">
            Use the shop&apos;s own number: it must be able to receive an SMS or a call, and must not be in use on the WhatsApp or WhatsApp Business app (delete that account first). The name below is what
            Meta reviews and may show customers.
          </p>
          <div className="grid gap-3 sm:grid-cols-[6rem_1fr_1fr]">
            <div className="flex flex-col gap-2">
              <Label htmlFor="countryCode">Country code</Label>
              <Input id="countryCode" name="countryCode" placeholder="91" inputMode="numeric" maxLength={4} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="phone-new">Phone number</Label>
              <Input id="phone-new" name="phone" placeholder="98765 43210" inputMode="tel" maxLength={20} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="displayName">Name customers see</Label>
              <Input id="displayName" name="displayName" placeholder="Ravi's Salon" maxLength={75} required />
            </div>
          </div>
        </StepForm>
      )}

      {numberStep === "added" && (
        <StepForm action={requestCodeAction} id={automationId} submit="Send the code">
          <p className="text-muted-foreground">
            Added <span className="font-medium text-foreground">{phone}</span> as <span className="font-medium text-foreground">{displayName}</span>. Meta will now text or call this number with a 6-digit
            code. Make sure the shop owner has the phone in hand.
          </p>
          <div className="flex max-w-xs flex-col gap-2">
            <Label htmlFor="method">How should Meta send it?</Label>
            <NativeSelect id="method" name="method" defaultValue="SMS">
              <option value="SMS">Text message</option>
              <option value="VOICE">Phone call</option>
            </NativeSelect>
          </div>
        </StepForm>
      )}

      {numberStep === "code_sent" && (
        <>
          <StepForm action={verifyNumberAction} id={automationId} submit="Verify and register">
            <p className="text-muted-foreground">Enter the code the shop owner received on {phone}.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="code">Verification code</Label>
                <Input id="code" name="code" placeholder="123-456" inputMode="numeric" maxLength={9} required autoComplete="one-time-code" />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="pin">Existing 2-step PIN (only if the number had one)</Label>
                <Input id="pin" name="pin" inputMode="numeric" maxLength={6} placeholder="leave empty for a new number" />
              </div>
            </div>
          </StepForm>
          <StepForm action={requestCodeAction} id={automationId} submit="Send the code again">
            <input type="hidden" name="method" value="SMS" />
          </StepForm>
        </>
      )}

      {numberStep === "verified" && (
        <StepForm action={registerNumberAction} id={automationId} submit="Register again">
          <p className="text-muted-foreground">The code was accepted, but Meta did not finish registering the number. Try again; if the number had a 2-step PIN, enter it.</p>
          <div className="flex max-w-xs flex-col gap-2">
            <Label htmlFor="pin2">Existing 2-step PIN (optional)</Label>
            <Input id="pin2" name="pin" inputMode="numeric" maxLength={6} />
          </div>
        </StepForm>
      )}

      {numberStep === "registered" && (
        <div className="flex flex-col gap-3">
          <p>
            <span className="font-medium">{phone}</span> is registered{displayName ? <> as <span className="font-medium">{displayName}</span></> : null}. Phone number ID{" "}
            <span className="font-mono">{phoneNumberId}</span> is saved above.
          </p>
          <StepForm action={refreshNumberAction} id={automationId} submit="Check the name review" />
        </div>
      )}

      {phoneNumberId && numberStep !== "registered" && numberStep !== "none" && (
        <p className="text-xs text-muted-foreground">Phone number ID {phoneNumberId} is saved.</p>
      )}
      {nameStatus && (
        <p className="text-xs text-muted-foreground">
          Name review: <span className="font-medium text-foreground">{nameStatus}</span>. Customers see the name only once Meta approves it (Meta decides when; for a new number the number itself may show first).
        </p>
      )}
    </div>
  );
}

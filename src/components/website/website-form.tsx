"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { FONTS, TEMPLATES, THEMES, type WebsiteConfig } from "@/domain/websites/config";
import { updateWebsiteAction, type WebsiteFormState } from "@/app/(app)/business/websites/actions";

/** Customises a website: look (template, theme, font) and words (name, tagline, about, contact). */
export function WebsiteForm({ websiteId, config, organizationName, defaultTagline }: { websiteId: string; config: WebsiteConfig; organizationName: string; defaultTagline: string }) {
  const [state, action, pending] = useActionState<WebsiteFormState, FormData>(updateWebsiteAction, null);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="websiteId" value={websiteId} />
      <div className="flex flex-col gap-2">
        <Label htmlFor="template">Template</Label>
        <NativeSelect id="template" name="template" defaultValue={config.template}>
          {Object.entries(TEMPLATES).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="theme">Colour</Label>
          <NativeSelect id="theme" name="theme" defaultValue={config.theme}>
            {Object.entries(THEMES).map(([id, t]) => (
              <option key={id} value={id}>
                {t.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="font">Font</Label>
          <NativeSelect id="font" name="font" defaultValue={config.font}>
            {Object.entries(FONTS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="siteName">Site name</Label>
        <Input id="siteName" name="siteName" defaultValue={config.siteName} placeholder={organizationName} maxLength={80} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="tagline">Tagline</Label>
        <Input id="tagline" name="tagline" defaultValue={config.tagline} placeholder={defaultTagline} maxLength={140} />
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Label htmlFor="about">About (a few sentences)</Label>
        <Textarea id="about" name="about" defaultValue={config.about} maxLength={600} rows={3} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="phone">Phone</Label>
        <Input id="phone" name="phone" defaultValue={config.phone} maxLength={40} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="email">Contact email</Label>
        <Input id="email" name="email" type="email" defaultValue={config.email} maxLength={120} />
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Label htmlFor="address">Address</Label>
        <Input id="address" name="address" defaultValue={config.address} maxLength={200} />
      </div>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save website"}
        </Button>
        {state && <p className={state.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>{state.message}</p>}
      </div>
    </form>
  );
}

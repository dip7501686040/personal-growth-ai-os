import { requireOrganizationAccess } from "@/lib/access";
import { notFound } from "next/navigation";
import { env } from "@/lib/env";
import { settingsOf } from "@/domain/booking/settings";
import { WEEKDAY_NAMES } from "@/domain/booking/time";
import { listAllCatalog } from "@/domain/orders/manage";
import { listOrganizationAgentDefs } from "@/domain/organizations/service";
import { getWeeklyHours, listAllServices, listClosures } from "@/domain/booking/manage";
import { ActionForm } from "@/components/organization/action-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { addClosureAction, removeClosureAction, saveHoursAction, saveCatalogItemAction, saveServiceAction, saveSettingsAction, toggleCatalogItemAction, toggleServiceAction } from "./actions";

export const metadata = { title: "Organization setup" };

const hhmm = (t: string) => t.slice(0, 5);

export default async function OrganizationSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access, organization, membership } = await requireOrganizationAccess(slug);
  if (access.role !== "admin" && membership?.role !== "owner") notFound();

  const agentDefs = await listOrganizationAgentDefs(organization.id);
  const hasBooking = agentDefs.some((a) => a.id === "booking_agent");
  const hasOrders = agentDefs.some((a) => a.id === "order_agent");
  const [services, hours, closures, catalog] = await Promise.all([
    hasBooking ? listAllServices(organization.id) : [],
    getWeeklyHours(organization.id),
    hasBooking ? listClosures(organization.id) : [],
    hasOrders ? listAllCatalog(organization.id) : [],
  ]);
  const s = settingsOf(organization);
  const link = `${env.APP_URL.replace(/\/$/, "")}/o/${organization.slug}`;
  const periods = (d: number) => hours.filter((h) => h.weekday === d);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Organization setup</h1>
        <p className="mt-1 text-sm text-muted-foreground">What your booking assistant tells customers. Changes apply to the next chat message.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Your customer link</CardTitle>
          <CardDescription>Share this link or put it on your Instagram, Google profile or a QR code.</CardDescription>
        </CardHeader>
        <CardContent>
          <a href={link} target="_blank" rel="noreferrer" className="break-all text-sm underline">
            {link}
          </a>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Organization details</CardTitle>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveSettingsAction} slug={organization.slug} label="Save" hidden={{ has_booking: hasBooking ? "1" : "0", has_orders: hasOrders ? "1" : "0" }} className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="name">Organization name</Label>
              <Input id="name" name="name" defaultValue={organization.name} required />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="timezone">Time zone</Label>
              <Input id="timezone" name="timezone" defaultValue={organization.timezone} placeholder="Asia/Kolkata" required />
            </div>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="greeting">Greeting (optional)</Label>
              <Input id="greeting" name="greeting" defaultValue={s.greeting ?? ""} maxLength={300} placeholder="Hi! Welcome to Raju Salon — how can I help?" />
            </div>
            {hasBooking && (
              <>
            <div className="flex flex-col gap-2">
              <Label htmlFor="confirmation_mode">New bookings</Label>
              <select id="confirmation_mode" name="confirmation_mode" defaultValue={s.confirmation_mode} className="h-9 rounded-md border bg-background px-3 text-sm">
                <option value="owner">Wait for my approval</option>
                <option value="auto">Confirm automatically</option>
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="cancellation_window_hours">Customers can change or cancel until (hours before)</Label>
              <Input id="cancellation_window_hours" name="cancellation_window_hours" type="number" min={0} max={168} defaultValue={s.cancellation_window_hours} />
            </div>
              </>
            )}
            {hasOrders && (
              <>
            <div className="flex flex-col gap-2">
              <Label htmlFor="accepts_delivery">Delivery</Label>
              <select id="accepts_delivery" name="accepts_delivery" defaultValue={s.accepts_delivery ? "yes" : "no"} className="h-9 rounded-md border bg-background px-3 text-sm">
                <option value="no">Pickup only</option>
                <option value="yes">Pickup and delivery</option>
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="minimum_order_amount">Minimum order ({organization.currency}, 0 for none)</Label>
              <Input id="minimum_order_amount" name="minimum_order_amount" type="number" min={0} step="0.01" defaultValue={s.minimum_order_amount} />
            </div>
              </>
            )}
          </ActionForm>
        </CardContent>
      </Card>

      {hasBooking && (
        <>
      <Card>
        <CardHeader>
          <CardTitle>Services</CardTitle>
          <CardDescription>What customers can book. Hidden services stay in your history but aren&apos;t offered.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {services.map((v) => (
            <div key={v.id} className="flex flex-col gap-2 border-b pb-4 last:border-b-0">
              <ActionForm action={saveServiceAction} slug={organization.slug} label="Update" size="sm" variant="outline" hidden={{ serviceId: v.id }} className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
                <div className="flex flex-col gap-1">
                  <Label className="text-xs">Name {!v.active && <Badge variant="secondary">hidden</Badge>}</Label>
                  <Input name="name" defaultValue={v.name} required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label className="text-xs">Minutes</Label>
                  <Input name="durationMin" type="number" min={5} max={720} defaultValue={v.durationMin} required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label className="text-xs">Price ({organization.currency})</Label>
                  <Input name="price" type="number" min={0} step="0.01" defaultValue={v.priceMinor == null ? "" : v.priceMinor / 100} />
                </div>
              </ActionForm>
              <ActionForm action={toggleServiceAction} slug={organization.slug} label={v.active ? "Hide from customers" : "Show to customers"} pendingLabel="…" size="sm" variant="ghost" hidden={{ serviceId: v.id, active: String(!v.active) }} />
            </div>
          ))}
          <div>
            <p className="mb-2 text-sm font-medium">Add a service</p>
            <ActionForm action={saveServiceAction} slug={organization.slug} label="Add service" pendingLabel="Adding…" className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Name</Label>
                <Input name="name" placeholder="Haircut" required />
              </div>
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Minutes</Label>
                <Input name="durationMin" type="number" min={5} max={720} defaultValue={30} required />
              </div>
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Price ({organization.currency})</Label>
                <Input name="price" type="number" min={0} step="0.01" />
              </div>
            </ActionForm>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Opening hours</CardTitle>
          <CardDescription>Leave a day empty if you&apos;re closed. Use the second row for a split day (e.g. lunch break).</CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveHoursAction} slug={organization.slug} label="Save hours" className="flex flex-col gap-4">
            <div className="grid gap-2">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <div key={d} className="grid grid-cols-[5.5rem_1fr_1fr] items-center gap-2 sm:grid-cols-[6rem_auto_auto_auto_auto]">
                  <span className="text-sm">{WEEKDAY_NAMES[d]}</span>
                  {[0, 1].map((i) => (
                    <div key={i} className="col-span-2 flex items-center gap-1 sm:col-span-1">
                      <Input name={`open_${d}_${i}`} type="time" defaultValue={periods(d)[i] ? hhmm(periods(d)[i].opensAt) : ""} aria-label={`${WEEKDAY_NAMES[d]} opens ${i + 1}`} />
                      <span className="text-muted-foreground">–</span>
                      <Input name={`close_${d}_${i}`} type="time" defaultValue={periods(d)[i] ? hhmm(periods(d)[i].closesAt) : ""} aria-label={`${WEEKDAY_NAMES[d]} closes ${i + 1}`} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Days off</CardTitle>
          <CardDescription>Holidays or trips. No bookings are offered on these dates.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {closures.length === 0 && <p className="text-sm text-muted-foreground">None.</p>}
          {closures.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {c.startsOn}
                {c.endsOn !== c.startsOn ? ` → ${c.endsOn}` : ""}
                {c.reason ? <span className="text-muted-foreground"> · {c.reason}</span> : null}
              </span>
              <ActionForm action={removeClosureAction} slug={organization.slug} label="Remove" pendingLabel="…" size="sm" variant="ghost" hidden={{ closureId: c.id }} />
            </div>
          ))}
          <ActionForm action={addClosureAction} slug={organization.slug} label="Add days off" pendingLabel="Adding…" className="grid gap-3 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
            <div className="flex flex-col gap-1">
              <Label className="text-xs">From</Label>
              <Input name="from" type="date" required />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">To (optional)</Label>
              <Input name="to" type="date" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Reason (optional)</Label>
              <Input name="reason" maxLength={120} placeholder="Diwali" />
            </div>
          </ActionForm>
        </CardContent>
      </Card>
        </>
      )}

      {hasOrders && (
        <Card>
          <CardHeader>
            <CardTitle>Menu / catalogue</CardTitle>
            <CardDescription>What customers can order. Mark an item unavailable when it runs out.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            {catalog.map((v) => (
              <div key={v.id} className="flex flex-col gap-2 border-b pb-4 last:border-b-0">
                <ActionForm action={saveCatalogItemAction} slug={organization.slug} label="Update" size="sm" variant="outline" hidden={{ itemId: v.id }} className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">Name {!v.available && <Badge variant="secondary">unavailable</Badge>}</Label>
                    <Input name="name" defaultValue={v.name} required />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">Category</Label>
                    <Input name="category" defaultValue={v.category ?? ""} maxLength={40} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">Price ({organization.currency})</Label>
                    <Input name="price" type="number" min={0} step="0.01" defaultValue={v.priceMinor / 100} required />
                  </div>
                </ActionForm>
                <ActionForm action={toggleCatalogItemAction} slug={organization.slug} label={v.available ? "Mark unavailable" : "Mark available"} pendingLabel="…" size="sm" variant="ghost" hidden={{ itemId: v.id, available: String(!v.available) }} />
              </div>
            ))}
            <div>
              <p className="mb-2 text-sm font-medium">Add an item</p>
              <ActionForm action={saveCatalogItemAction} slug={organization.slug} label="Add item" pendingLabel="Adding…" className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
                <div className="flex flex-col gap-1">
                  <Label className="text-xs">Name</Label>
                  <Input name="name" placeholder="Butter croissant" required />
                </div>
                <div className="flex flex-col gap-1">
                  <Label className="text-xs">Category</Label>
                  <Input name="category" maxLength={40} placeholder="Bakery" />
                </div>
                <div className="flex flex-col gap-1">
                  <Label className="text-xs">Price ({organization.currency})</Label>
                  <Input name="price" type="number" min={0} step="0.01" required />
                </div>
              </ActionForm>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

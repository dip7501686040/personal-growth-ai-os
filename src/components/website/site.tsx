import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { WEEKDAY_NAMES } from "@/domain/booking/time";
import { THEMES, copyFor, type WebsiteConfig } from "@/domain/websites/config";
import type { SiteData } from "@/domain/websites/site-data";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);
const hm = (t: string) => t.slice(0, 5);

/**
 * The organization's website for one agent. The template (classic / minimal) and the data sections depend on
 * the agent: a booking site lists services and opening hours, an ordering site lists the menu. The chat is the
 * agent, passed in as `chat` (null in the admin preview of a draft).
 */
export function Site({
  organizationName,
  agentId,
  config,
  data,
  chat,
  banner,
}: {
  organizationName: string;
  agentId: string;
  config: WebsiteConfig;
  data: SiteData;
  chat: ReactNode | null;
  banner?: ReactNode;
}) {
  const theme = THEMES[config.theme];
  const copy = copyFor(agentId);
  const name = config.siteName || organizationName;
  const tagline = config.tagline || copy.tagline;
  // Inside the site the app's primary colour is the theme's, so buttons (and the chat) pick it up.
  const style = { "--primary": theme.primary, "--primary-foreground": "oklch(0.99 0 0)", "--site-soft": theme.soft } as CSSProperties;
  const chatPanel = (
    <div id="chat" className="scroll-mt-6 overflow-hidden rounded-2xl border bg-background shadow-sm">
      {chat ?? (
        <div className="flex h-[420px] items-center justify-center p-6 text-center text-sm text-muted-foreground">
          The chat appears here once this website is live.
        </div>
      )}
    </div>
  );

  return (
    <div style={style} className={cn("min-h-svh bg-background text-foreground", config.font === "serif" ? "font-serif" : "font-sans")}>
      {banner}
      {config.template === "minimal" ? (
        <div className="mx-auto flex max-w-2xl flex-col gap-8 px-5 py-8">
          <header className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{name}</h1>
            <p className="text-muted-foreground">{tagline}</p>
          </header>
          {chatPanel}
          {config.about && <p className="leading-relaxed">{config.about}</p>}
          <Details data={data} config={config} />
        </div>
      ) : (
        <>
          <section className="border-b" style={{ backgroundColor: "var(--site-soft)" }}>
            <div className="mx-auto max-w-5xl px-5 py-14">
              <h1 className="text-4xl font-semibold tracking-tight">{name}</h1>
              <p className="mt-3 max-w-xl text-lg text-muted-foreground">{tagline}</p>
              {config.about && <p className="mt-4 max-w-2xl leading-relaxed">{config.about}</p>}
              <a href="#chat" className="mt-6 inline-flex h-10 items-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground">
                {copy.cta}
              </a>
            </div>
          </section>
          <div className="mx-auto grid max-w-5xl gap-8 px-5 py-10 lg:grid-cols-[1fr_380px]">
            <Details data={data} config={config} />
            <div className="lg:sticky lg:top-6 lg:self-start">{chatPanel}</div>
          </div>
        </>
      )}
      <footer className="border-t py-6 text-center text-xs text-muted-foreground">{name}</footer>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

function Details({ data, config }: { data: SiteData; config: WebsiteConfig }) {
  return (
    <div className="flex flex-col gap-8">
      {data.kind === "booking" && <BookingDetails data={data} />}
      {data.kind === "order" && <OrderDetails data={data} />}
      <Contact config={config} />
    </div>
  );
}

function BookingDetails({ data }: { data: Extract<SiteData, { kind: "booking" }> }) {
  const days = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ d, rows: data.hours.filter((h) => h.weekday === d) }));
  return (
    <>
      <Section title="Services">
        {data.services.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ask in the chat what we offer.</p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {data.services.map((s) => (
              <li key={s.id} className="flex items-start justify-between gap-4 p-4">
                <div>
                  <p className="font-medium">{s.name}</p>
                  {s.description && <p className="text-sm text-muted-foreground">{s.description}</p>}
                  <p className="text-xs text-muted-foreground">{s.durationMin} min</p>
                </div>
                {s.priceMinor != null && <p className="shrink-0 font-medium tabular-nums">{money(s.priceMinor, data.currency)}</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {data.hours.length > 0 && (
        <Section title="Opening hours">
          <dl className="grid max-w-sm grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            {days.map(({ d, rows }) => (
              <div key={d} className="contents">
                <dt className="text-muted-foreground">{WEEKDAY_NAMES[d]}</dt>
                <dd>{rows.length ? rows.map((r) => `${hm(r.opensAt)}–${hm(r.closesAt)}`).join(", ") : "Closed"}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
    </>
  );
}

function OrderDetails({ data }: { data: Extract<SiteData, { kind: "order" }> }) {
  return (
    <>
      <Section title="Menu">
        {data.categories.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ask in the chat what we have today.</p>
        ) : (
          data.categories.map((c) => (
            <div key={c.name} className="flex flex-col gap-2">
              <h3 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">{c.name}</h3>
              <ul className="divide-y rounded-xl border">
                {c.items.map((i) => (
                  <li key={i.id} className="flex items-start justify-between gap-4 p-4">
                    <div>
                      <p className="font-medium">{i.name}</p>
                      {i.description && <p className="text-sm text-muted-foreground">{i.description}</p>}
                    </div>
                    <p className="shrink-0 font-medium tabular-nums">{money(i.priceMinor, data.currency)}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </Section>
      <Section title="Pickup & delivery">
        <ul className="list-inside list-disc text-sm">
          <li>{data.acceptsDelivery ? "Pickup and delivery" : "Pickup only"}</li>
          {data.minimumOrderAmount > 0 && <li>Minimum order {money(data.minimumOrderAmount * 100, data.currency)}</li>}
          <li>Orders are confirmed by the business after you place them.</li>
        </ul>
      </Section>
    </>
  );
}

function Contact({ config }: { config: WebsiteConfig }) {
  if (!config.phone && !config.email && !config.address) return null;
  return (
    <Section title="Contact">
      <ul className="flex flex-col gap-1 text-sm">
        {config.phone && <li>Phone: <a className="underline" href={`tel:${config.phone.replace(/[^+\d]/g, "")}`}>{config.phone}</a></li>}
        {config.email && <li>Email: <a className="underline" href={`mailto:${config.email}`}>{config.email}</a></li>}
        {config.address && <li>{config.address}</li>}
      </ul>
    </Section>
  );
}

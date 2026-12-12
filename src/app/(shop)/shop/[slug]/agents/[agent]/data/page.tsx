import { notFound } from "next/navigation";
import { requireShopAccess } from "@/lib/access";
import { getShopAgent, listShopBookings, listShopOrders } from "@/domain/shops/service";
import { localDateString, localTimeString } from "@/domain/booking/time";
import { BookingActions, OrderActions } from "@/components/shop/booking-actions";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const metadata = { title: "Agent data" };

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);

export default async function AgentDataPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  const { access, shop } = await requireShopAccess(slug);
  const def = await getShopAgent(shop.id, agent, { admin: access.role === "admin" });
  if (!def) notFound();

  if (def.id === "booking_agent") {
    const rows = await listShopBookings(shop.id);
    if (rows.length === 0) return <p className="text-sm text-muted-foreground">No bookings yet.</p>;
    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Service</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((b) => (
            <TableRow key={b.id}>
              <TableCell>
                {localDateString(b.startsAt, shop.timezone)} {localTimeString(b.startsAt, shop.timezone)}
              </TableCell>
              <TableCell>{b.service}</TableCell>
              <TableCell>
                {b.customer}
                {b.phone ? <span className="text-muted-foreground"> · {b.phone}</span> : null}
              </TableCell>
              <TableCell>
                <Badge variant="secondary">{b.status.replace("_", " ")}</Badge>
              </TableCell>
              <TableCell>
                <BookingActions slug={shop.slug} bookingId={b.id} status={b.status} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }

  const rows = await listShopOrders(shop.id);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No orders yet.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Placed</TableHead>
          <TableHead>Customer</TableHead>
          <TableHead>Items</TableHead>
          <TableHead>Total</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell>
              {localDateString(o.createdAt, shop.timezone)} {localTimeString(o.createdAt, shop.timezone)}
            </TableCell>
            <TableCell>
              {o.customer}
              {o.phone ? <span className="text-muted-foreground"> · {o.phone}</span> : null}
            </TableCell>
            <TableCell className="max-w-xs whitespace-normal">
              {o.items}
              {o.notes ? <span className="block text-xs text-muted-foreground">{o.notes}</span> : null}
            </TableCell>
            <TableCell className="tabular-nums">{money(o.totalMinor, shop.currency)}</TableCell>
            <TableCell>
              <Badge variant="secondary">
                {o.status} · {o.fulfillment}
              </Badge>
            </TableCell>
            <TableCell>
              <OrderActions slug={shop.slug} orderId={o.id} status={o.status} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

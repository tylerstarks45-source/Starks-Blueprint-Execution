import React, { useMemo, useState } from 'react';
import { ShoppingCart } from 'lucide-react';
import { Card, Field, input } from '@/components/empire/ui.jsx';
import {
  ActionForm,
  DataStatus,
  JsonBlock,
  KeyValue,
  LifecycleShell,
  StateBadge,
  apiFetch,
  asArray,
  fmtCents,
  fmtDate,
  useApi,
  useBusinesses,
} from '@/lib/lifecycle.jsx';

const key = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const signed = (value) => value == null ? '—' : value > 0 ? `+${value}` : String(value);

export default function CommercePage() {
  const businessesState = useBusinesses();
  const businessOptions = useMemo(() => businessesState.businesses.map((b) => ({ value: b.id, label: b.name ?? `Business #${b.id}` })), [businessesState.businesses]);
  const [businessId, setBusinessId] = useState('');
  const selectedBusinessId = businessId || businessesState.businesses[0]?.id || '';
  const inventoryState = useApi(selectedBusinessId ? `/api/commerce/inventory?businessId=${selectedBusinessId}` : null, [selectedBusinessId]);
  const inventoryItems = asArray(inventoryState.data, 'items');
  const movements = asArray(inventoryState.data, 'movements');
  const inventoryById = new Map(inventoryItems.map((item) => [item.id, item]));
  const reloadInventory = () => inventoryState.reload();

  return (
    <LifecycleShell title="Commerce" icon={ShoppingCart} subtitle="Unified commerce lifecycle operations. Payment completion, access grants and delivery are server-verified only; test/sandbox records are never labeled live settlement.">
      <Card title="Inventory scope">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Business">
            <select className={input} value={selectedBusinessId} onChange={(e) => setBusinessId(e.target.value)}>
              {!businessOptions.length && <option value="">No businesses available</option>}
              {businessOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </Field>
          <div className="flex items-end"><StateBadge>server-verified commerce records</StateBadge></div>
        </div>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Update product status"
          fields={[
            { name: 'productId', label: 'Product ID', required: true },
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'status', label: 'Status', type: 'select', required: true, options: ['draft', 'active', 'paused', 'archived', 'out_of_stock'] },
          ]}
          submitLabel="Update status"
          confirm="Change this product status?"
          onSubmit={async ({ productId, ...payload }) => apiFetch(`/api/commerce/products/${encodeURIComponent(productId)}/status`, { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Create product variant"
          initialValues={{ currency: 'USD', attributes: '{}' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'productId', label: 'Product ID', required: true },
            { name: 'title', label: 'Variant title', required: true },
            { name: 'sku', label: 'SKU' },
            { name: 'priceCents', label: 'Price cents', type: 'number', required: true },
            { name: 'currency', label: 'Currency' },
            { name: 'attributes', label: 'Attributes JSON', type: 'json' },
          ]}
          submitLabel="Create variant"
          onSubmit={async ({ priceCents, ...payload }) => {
            if (!Number.isInteger(priceCents) || priceCents <= 0) throw new Error('Price cents must be a positive integer');
            const result = await apiFetch('/api/commerce/variants', { method: 'POST', body: { ...payload, price: priceCents / 100 } });
            reloadInventory();
            return result;
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create supplier"
          initialValues={{ stockItems: '[{"supplierSku":"","productId":"","quantity":0}]' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'name', label: 'Supplier name', required: true },
            { name: 'stockItems', label: 'Stock items JSON array', type: 'json', required: true, hint: 'Each row needs supplierSku, productId and quantity; variantId/costCents/currency are optional.' },
          ]}
          submitLabel="Create supplier"
          onSubmit={async (payload) => { const result = await apiFetch('/api/commerce/suppliers', { method: 'POST', body: payload }); reloadInventory(); return result; }}
        />
        <ActionForm
          title="Sync supplier stock"
          initialValues={{ operationKey: key('supplier-sync'), updates: '[{"supplierSku":"","delta":0}]' }}
          fields={[
            { name: 'supplierId', label: 'Supplier ID', required: true },
            { name: 'operationKey', label: 'Operation key', required: true },
            { name: 'occurredAt', label: 'Observed at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z', hint: 'Use the supplier observation time for delayed stock updates.' },
            { name: 'updates', label: 'Updates JSON array', type: 'json', required: true, hint: 'Delta must be a non-zero integer.' },
          ]}
          submitLabel="Sync stock"
          confirm="Apply this supplier stock sync?"
          onSubmit={async ({ supplierId, ...payload }) => { const result = await apiFetch(`/api/commerce/suppliers/${encodeURIComponent(supplierId)}/sync`, { method: 'POST', body: payload }); reloadInventory(); return result; }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Create checkout session"
          description="Exact line items and currency are sent to the server. Completing payment requires a separate server-side completion call; a client redirect alone never grants access."
          initialValues={{ idempotencyKey: key('checkout'), currency: 'USD', attribution: '{}', items: '[{"productId":"","itemType":"digital","quantity":1}]' }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'customerId', label: 'Customer ID', required: true },
            { name: 'offerId', label: 'Offer ID' },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'items', label: 'Line items JSON array', type: 'json', required: true, hint: 'itemType: digital, physical, subscription or license.' },
            { name: 'attribution', label: 'Attribution JSON', type: 'json' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create checkout"
          onSubmit={async (payload) => apiFetch('/api/commerce/checkout-sessions', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Complete or cancel checkout"
          description="Use completion only for a server-verified payment event/test receipt. Cancellation requires explicit confirmation."
          initialValues={{ action: 'complete', feeCents: 0 }}
          fields={[
            { name: 'checkoutId', label: 'Checkout ID', required: true },
            { name: 'action', label: 'Action', type: 'select', required: true, options: ['complete', 'cancel'] },
            { name: 'paymentKey', label: 'Payment provider receipt/event reference', hint: 'Required for complete; never auto-generated.' },
            { name: 'occurredAt', label: 'Payment occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
            { name: 'feeCents', label: 'Fee cents', type: 'number' },
          ]}
          submitLabel="Apply checkout action"
          confirm="Apply this checkout state change?"
          onSubmit={async ({ checkoutId, action, ...payload }) => {
            if (action === 'complete' && (!payload.paymentKey || String(payload.paymentKey).trim().length < 4)) throw new Error('Enter the server-verified payment receipt/event reference before completing checkout');
            return apiFetch(`/api/commerce/checkout-sessions/${encodeURIComponent(checkoutId)}/${action}`, { method: 'POST', body: action === 'cancel' ? undefined : payload });
          }}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <ActionForm
          title="Ingest commerce event"
          initialValues={{ eventKey: key('commerce-event') }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'eventKey', label: 'Event key', required: true },
            { name: 'eventType', label: 'Event type', type: 'select', required: true, options: ['renewal_succeeded', 'renewal_failed', 'cancellation', 'dispute_opened', 'dispute_closed', 'refund_succeeded', 'fulfillment_update'] },
            { name: 'occurredAt', label: 'Occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z', hint: 'Required when importing delayed provider events so stale updates cannot overwrite newer state.' },
            { name: 'orderId', label: 'Order ID' },
            { name: 'subscriptionContractId', label: 'Subscription contract ID' },
            { name: 'amountCents', label: 'Amount cents', type: 'number' },
            { name: 'feeCents', label: 'Fee cents', type: 'number' },
            { name: 'currency', label: 'Currency' },
            { name: 'outcome', label: 'Dispute outcome', type: 'select', options: ['won', 'lost'] },
            { name: 'fulfillmentId', label: 'Fulfillment ID' },
            { name: 'fulfillmentStatus', label: 'Fulfillment status', type: 'select', options: ['processing', 'shipped', 'in_transit', 'delivered', 'failed', 'uncertain', 'cancelled'] },
            { name: 'trackingReference', label: 'Tracking reference' },
            { name: 'returnId', label: 'Return ID' },
            { name: 'reason', label: 'Reason' },
            { name: 'revokeAccess', label: 'Revoke access', type: 'checkbox' },
          ]}
          submitLabel="Ingest event"
          onSubmit={async (payload) => apiFetch('/api/commerce/events', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Record usage event"
          initialValues={{ idempotencyKey: key('usage'), currency: 'USD', quantity: 1, unitAmountCents: 0 }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'customerId', label: 'Customer ID', required: true },
            { name: 'subscriptionContractId', label: 'Subscription contract ID' },
            { name: 'entitlementId', label: 'Entitlement ID' },
            { name: 'metric', label: 'Metric', required: true },
            { name: 'quantity', label: 'Quantity', type: 'number', required: true },
            { name: 'unitAmountCents', label: 'Unit amount cents', type: 'number', required: true },
            { name: 'currency', label: 'Currency', required: true },
            { name: 'occurredAt', label: 'Occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Record usage"
          onSubmit={async (payload) => apiFetch('/api/commerce/usage-events', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Create return"
          initialValues={{ idempotencyKey: key('return'), quantity: 1 }}
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'orderId', label: 'Order ID', required: true },
            { name: 'lineId', label: 'Line ID', required: true },
            { name: 'quantity', label: 'Quantity', type: 'number', required: true },
            { name: 'amountCents', label: 'Amount cents', type: 'number' },
            { name: 'restock', label: 'Restock', type: 'checkbox' },
            { name: 'revokeAccess', label: 'Revoke access', type: 'checkbox' },
            { name: 'occurredAt', label: 'Return occurred at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
            { name: 'idempotencyKey', label: 'Idempotency key', required: true },
          ]}
          submitLabel="Create return"
          confirm="Create this return record?"
          onSubmit={async (payload) => apiFetch('/api/commerce/returns', { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Activate license"
          description="License activation is server-validated and idempotent."
          initialValues={{ activationKey: key('activation') }}
          fields={[
            { name: 'licenseKey', label: 'License key', required: true },
            { name: 'activationKey', label: 'Activation key', required: true },
            { name: 'deviceFingerprint', label: 'Device fingerprint', required: true },
          ]}
          submitLabel="Activate license"
          onSubmit={async (payload) => apiFetch('/api/commerce/licenses/activate', { method: 'POST', body: payload })}
        />
        <ActionForm
          title="Deliver digital good"
          description="Delivery requires the server-issued delivery token."
          fields={[
            { name: 'deliveryId', label: 'Delivery ID', required: true },
            { name: 'token', label: 'Delivery token', required: true },
            { name: 'deliveredAt', label: 'Delivered at ISO/UTC', placeholder: '2026-01-01T00:00:00.000Z' },
          ]}
          submitLabel="Mark delivered"
          confirm="Mark this digital delivery as delivered through the server?"
          onSubmit={async ({ deliveryId, ...payload }) => apiFetch(`/api/commerce/digital-deliveries/${encodeURIComponent(deliveryId)}/deliver`, { method: 'POST', body: payload })}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <ActionForm
          title="Inspect order"
          fields={[{ name: 'orderId', label: 'Order ID', required: true }]}
          submitLabel="Load order detail"
          onSubmit={async ({ orderId }) => apiFetch(`/api/commerce/orders/${encodeURIComponent(orderId)}`)}
          renderResult={(detail) => (
            <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
              <div className="grid gap-3 md:grid-cols-4">
                <KeyValue label="Order status" value={<StateBadge>{detail.order?.status}</StateBadge>} />
                <KeyValue label="Payment" value={<StateBadge>{detail.order?.paymentStatus}</StateBadge>} />
                <KeyValue label="Fulfillment" value={<StateBadge>{detail.order?.fulfillmentStatus}</StateBadge>} />
                <KeyValue label="Total" value={fmtCents(detail.order?.totalCents, detail.order?.currency)} />
                <KeyValue label="Fees" value={fmtCents(detail.order?.feeCents, detail.order?.currency)} />
                <KeyValue label="Net" value={fmtCents(detail.order?.netCents, detail.order?.currency)} />
                <KeyValue label="Customer" value={detail.order?.customerId} />
                <KeyValue label="Attribution" value={detail.order?.attribution ? JSON.stringify(detail.order.attribution) : '—'} />
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Line items</h4><div className="space-y-2">{asArray(detail, 'items').map((item) => <div key={item.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{item.title} × {item.quantity}</span><span>{fmtCents(item.totalAmountCents, detail.order?.currency)}</span></div><div>{item.itemType} · product {item.productId}{item.variantId ? ` · variant ${item.variantId}` : ''} · {item.deliveryState}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Ledger events</h4><div className="space-y-2">{asArray(detail, 'ledgerEntries').map((entry) => <div key={entry.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55"><div className="flex justify-between gap-2"><span>{entry.entryType}</span><span>{fmtCents(entry.amountCents, entry.currency ?? detail.order?.currency)}</span></div><div>{entry.direction ?? ''} · fee {fmtCents(entry.feeCents, entry.currency ?? detail.order?.currency)} · {fmtDate(entry.postedAt)}</div></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Entitlements / licenses / delivery</h4><div className="space-y-2">{asArray(detail, 'entitlements').map((row) => <div key={row.entitlementId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">{row.scopeType}:{row.scopeId} <StateBadge>{row.status}</StateBadge></div>)}{asArray(detail, 'licenses').map((row) => <div key={row.licenseId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">License {row.licenseId} · {row.seats} seat(s) <StateBadge>{row.status}</StateBadge></div>)}{asArray(detail, 'deliveries').map((row) => <div key={row.deliveryId} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">Delivery {row.artifactLabel} · digest {row.contentDigest} <StateBadge>{row.status}</StateBadge></div>)}</div></div>
                <div><h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/45">Fulfillment / returns / settlements</h4><div className="space-y-2">{asArray(detail, 'fulfillments').map((row) => <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">Fulfillment {row.fulfillmentId ?? row.id} <StateBadge>{row.status}</StateBadge> {row.trackingReference ?? ''}</div>)}{asArray(detail, 'returns').map((row) => <div key={row.returnId ?? row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">Return {row.returnId ?? row.id} · qty {row.quantity} <StateBadge>{row.status}</StateBadge></div>)}{asArray(detail, 'settlements').map((row) => <div key={row.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">Settlement {row.settlementId ?? row.id} · {fmtCents(row.amountCents, row.currency ?? detail.order?.currency)} <StateBadge>{row.status}</StateBadge></div>)}</div></div>
              </div>
              <details><summary className="cursor-pointer text-xs text-cyan-300">Lifecycle events and raw order JSON</summary><JsonBlock value={detail} /></details>
            </div>
          )}
        />
        <ActionForm
          title="Inspect customer access"
          fields={[
            { name: 'businessId', label: 'Business', type: 'select', required: true, options: businessOptions },
            { name: 'customerId', label: 'Customer ID', required: true },
          ]}
          submitLabel="Load access state"
          onSubmit={async ({ businessId, customerId }) => apiFetch(`/api/commerce/customers/${encodeURIComponent(customerId)}/access?businessId=${businessId}`)}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Inventory items">
          <DataStatus state={inventoryState} empty="No commerce inventory items for this business.">
            <div className="space-y-2">
              {inventoryItems.map((item) => (
                <div key={item.id ?? item.inventoryItemId} className="rounded-xl border border-white/10 p-3 text-xs text-white/55">
                  <div className="flex flex-wrap justify-between gap-2"><span className="text-sm font-semibold text-white">{item.title ?? item.productId} {item.variantId ? `· ${item.variantId}` : ''}</span><StateBadge>{item.status ?? 'tracked'}</StateBadge></div>
                  <div className="mt-2 grid gap-2 md:grid-cols-4"><span>On hand: {item.onHand ?? '—'}</span><span>Reserved: {item.reserved ?? '—'}</span><span>SKU: {item.sku ?? '—'}</span><span>Updated: {fmtDate(item.updatedAt)}</span></div>
                </div>
              ))}
            </div>
          </DataStatus>
        </Card>
        <Card title="Inventory movements">
          <DataStatus state={inventoryState} empty="No inventory movements for this business.">
            <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {movements.map((movement) => {
                const item = inventoryById.get(movement.inventoryDbId);
                const onHandDelta = movement.onHandBefore != null && movement.onHandAfter != null ? movement.onHandAfter - movement.onHandBefore : null;
                const reservedDelta = movement.reservedBefore != null && movement.reservedAfter != null ? movement.reservedAfter - movement.reservedBefore : null;
                return (
                <div key={movement.id} className="rounded-lg border border-white/10 p-2 text-xs text-white/55">
                  <div className="flex flex-wrap justify-between gap-2"><span>{movement.movementType ?? movement.reason ?? 'movement'}</span><span>{fmtDate(movement.createdAt)}</span></div>
                  <div className="mt-1">Recorded quantity: {movement.quantity ?? '—'} · product {item?.productId ?? '—'}{item?.variantId ? ` · variant ${item.variantId}` : ''}</div>
                  <div className="mt-1">On hand: {movement.onHandBefore ?? '—'} → {movement.onHandAfter ?? '—'} ({signed(onHandDelta)}) · reserved: {movement.reservedBefore ?? '—'} → {movement.reservedAfter ?? '—'} ({signed(reservedDelta)})</div>
                  {movement.metadata && <JsonBlock value={movement.metadata} />}
                </div>
                );
              })}
            </div>
          </DataStatus>
        </Card>
      </div>
    </LifecycleShell>
  );
}

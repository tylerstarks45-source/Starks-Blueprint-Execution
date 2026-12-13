import { BaseConnector, TestResult, ExecResult } from "./base";
import { publicFetch, transport } from "./public-https";
import { isBlockedUrl } from "./ssrf-guard";

export class ShopifyConnector extends BaseConnector {
  readonly id = "shopify";
  readonly displayName = "Shopify";
  readonly category = "ecommerce";
  readonly authType = "api_key" as const;
  readonly requiredCredentials = ["SHOPIFY_SHOP_DOMAIN", "SHOPIFY_ACCESS_TOKEN"];
  readonly actionSupport = { syncInventory: "manual_required" } as const;
  readonly actions = ["createProduct", "getOrders", "getProducts", "syncInventory", "updateProduct", "createCollection"];

  private base() {
    return `https://${this.creds["SHOPIFY_SHOP_DOMAIN"]}/admin/api/2024-01`;
  }
  private headers() {
    return { "X-Shopify-Access-Token": this.creds["SHOPIFY_ACCESS_TOKEN"], "Content-Type": "application/json" };
  }

  private validateDomain(action?: string): string | null {
    const domain = this.creds["SHOPIFY_SHOP_DOMAIN"] ?? "";
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain)) {
      return ["getProducts", "getOrders"].includes(action ?? "")
        ? "Use the store's myshopify.com domain for Admin API reads."
        : "Use the store's myshopify.com domain for Shopify Admin API operations.";
    }
    if (isBlockedUrl(`https://${domain}`)) {
      return "SHOPIFY_SHOP_DOMAIN resolves to a blocked or private address";
    }
    return null;
  }

  async testConnection(): Promise<TestResult> {
    const domain = this.creds["SHOPIFY_SHOP_DOMAIN"];
    const token = this.creds["SHOPIFY_ACCESS_TOKEN"];
    if (!domain || !token) {
      return { ok: false, latencyMs: 0, message: "SHOPIFY_SHOP_DOMAIN and SHOPIFY_ACCESS_TOKEN required" };
    }
    const domainError = this.validateDomain();
    if (domainError) return { ok: false, latencyMs: 0, message: domainError };
    const start = Date.now();
    try {
      const url = new URL(`${this.base()}/shop.json`);
      url.searchParams.set("fields", "name");
      const res = await publicFetch(url, { headers: this.headers() });
      const latencyMs = Date.now() - start;
      if (res.ok) {
        const data = await res.json() as { shop?: { name?: string } };
        return { ok: true, latencyMs, message: `Connected to ${data.shop?.name ?? domain}` };
      }
      return { ok: false, latencyMs, message: `Shopify returned ${res.status}` };
    } catch (err: unknown) {
      return { ok: false, latencyMs: Date.now() - start, message: String(err) };
    }
  }

  async execute(action: string, params: Record<string, unknown>): Promise<ExecResult> {
    const domain = this.creds["SHOPIFY_SHOP_DOMAIN"];
    const token = this.creds["SHOPIFY_ACCESS_TOKEN"];
    if (!domain || !token) return { ok: false, error: "SHOPIFY_SHOP_DOMAIN and SHOPIFY_ACCESS_TOKEN required" };
    const domainError = this.validateDomain(action);
    if (domainError) return { ok: false, error: domainError };

    try {
      if (action === "syncInventory") return { ok: false, error: "Inventory synchronization requires a fulfillment or inventory integration." };
      if (action === "getProducts") {
        const res = await transport.send(new URL(`${this.base()}/products.json?limit=10&fields=id,title`), { method: "GET", headers: this.headers() });
        if (res.status !== 200) return { ok: false, error: `Shopify ${res.status}` };
        const data = JSON.parse(res.text) as { products?: Array<{ id?: number; title?: string }> };
        return { ok: true, data: { count: data.products?.length ?? 0, products: data.products?.slice(0, 3).map(p => ({ id: p.id, title: p.title })) } };
      }
      if (action === "getOrders") {
        const res = await transport.send(new URL(`${this.base()}/orders.json?status=any&limit=10&fields=id`), { method: "GET", headers: this.headers() });
        if (res.status !== 200) return { ok: false, error: `Shopify ${res.status}` };
        const data = JSON.parse(res.text) as { orders?: unknown[] };
        return { ok: true, data: { count: data.orders?.length ?? 0, message: `Retrieved ${data.orders?.length ?? 0} recent orders` } };
      }
      if (action === "createProduct") {
        const status = params["status"] === "active" ? "active" : "draft";
        const price = Number(params["price"] ?? 0);
        if (status === "active" && (!Number.isFinite(price) || price <= 0)) {
          return { ok: false, error: "Active Shopify products require an explicit positive price" };
        }
        const body = {
          product: {
            title: (params["title"] as string) ?? "New Product",
            body_html: (params["description"] as string) ?? "",
            vendor: (params["vendor"] as string) ?? "SBEP",
            product_type: (params["type"] as string) ?? "Digital",
            status,
            variants: [{ price: String(price), sku: (params["sku"] as string) ?? "" }],
          },
        };
        const url = new URL(`${this.base()}/products.json`);
        url.searchParams.set("fields", "id,title,status");
        const res = await publicFetch(url, {
          method: "POST", headers: this.headers(), body: JSON.stringify(body),
        });
        if (!res.ok) return { ok: false, error: `Shopify ${res.status}` };
        const data = await res.json() as { product?: { id?: number; title?: string; status?: string; admin_graphql_api_id?: string } };
        return { ok: true, data: { id: data.product?.id, title: data.product?.title, status: data.product?.status, message: `Product "${data.product?.title}" created as ${data.product?.status ?? "draft"}` } };
      }
      if (action === "updateProduct") {
        const productId = String(params["productId"] ?? "");
        if (!/^[1-9]\d*$/.test(productId)) return { ok: false, error: "productId must be a positive number" };
        const body = { product: { title: params["title"], body_html: params["description"] } };
        const url = new URL(`${this.base()}/products/${productId}.json`);
        url.searchParams.set("fields", "id,title");
        const res = await publicFetch(url, {
          method: "PUT", headers: this.headers(), body: JSON.stringify(body),
        });
        if (!res.ok) return { ok: false, error: `Shopify ${res.status}` };
        const data = await res.json() as { product?: { id?: number; title?: string } };
        return { ok: true, data: { id: data.product?.id, title: data.product?.title } };
      }
      if (action === "createCollection") {
        const title = (params["title"] as string) ?? "New Collection";
        const body_html = (params["description"] as string) ?? "";
        const url = new URL(`${this.base()}/custom_collections.json`);
        url.searchParams.set("fields", "id,title,handle");
        const res = await publicFetch(url, {
          method: "POST", headers: this.headers(),
          body: JSON.stringify({ custom_collection: { title, body_html, published: (params["published"] as boolean) ?? false } }),
        });
        if (!res.ok) { const e = await res.text(); return { ok: false, error: `Shopify ${res.status}: ${e.slice(0, 200)}` }; }
        const data = await res.json() as { custom_collection?: { id?: number; title?: string; handle?: string } };
        return { ok: true, data: { id: data.custom_collection?.id, title: data.custom_collection?.title, handle: data.custom_collection?.handle, message: `Shopify collection "${data.custom_collection?.title}" created (ID: ${data.custom_collection?.id})` } };
      }
      return { ok: false, error: `Unknown Shopify action: ${action}. Available: createProduct, getOrders, getProducts, syncInventory, updateProduct, createCollection` };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

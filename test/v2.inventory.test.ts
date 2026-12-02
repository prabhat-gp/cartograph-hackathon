import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildInventory } from "../src/v2/inventory";
import { humanize, maskTs } from "../src/v2/inventory/lex";
import type { Inventory } from "../src/v2/inventory/types";
import { allSlices, unreached } from "../src/v2/slices";
import { buildBlueprint } from "../src/v2/blueprint";
import { buildArchitecture } from "../src/v2/architecture";

const FIXTURES = path.join(__dirname, "fixtures", "v2");

function load(name: string) {
  const root = path.join(FIXTURES, name);
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
  return walk(root).map((p) => ({ path: path.relative(root, p), content: readFileSync(p, "utf8") }));
}

const has = (inv: Inventory, from: string, to: string, kind?: string) =>
  inv.links.some((l) => l.from === from && l.to === to && (!kind || l.kind === kind));
const el = (inv: Inventory, id: string) => inv.elements.find((e) => e.id === id);

describe("SAP Commerce Accelerator inventory", () => {
  const inv = buildInventory("acme", "sha", load("accelerator"));
  const W = "hybris/bin/custom/acmestorefront/web/webroot/WEB-INF";
  const cartJsp = `jsp:${W}/views/responsive/pages/cart/cartPage.jsp`;
  const showCart = "java:com.acme.storefront.controllers.pages.CartPageController#showCart";
  const applyVoucher = "java:com.acme.storefront.controllers.pages.CartPageController#applyVoucher";

  it("detects the stack", () => {
    expect(inv.stack).toEqual(expect.arrayContaining(["SAP Commerce", "Accelerator storefront", "Spring", "JSP"]));
  });

  it("lists every entry point and nothing else", () => {
    expect(new Set(inv.entryPoints)).toEqual(new Set([
      showCart, applyVoucher,
      "cronjob:cartCleanupCronJob", "process:order-process", "java:com.acme.core.event.OrderConfirmationEventListener",
    ]));
  });

  it("builds endpoint paths from class and method mappings, constants included", () => {
    expect(el(inv, showCart)?.meta?.http).toEqual(["GET /cart"]);
    expect(el(inv, applyVoucher)?.meta?.http).toEqual(["POST /cart/voucher/apply"]);
  });

  it("follows a Spring alias override to the project facade", () => {
    expect(has(inv, showCart, "java:com.acme.facades.cart.AcmeCartFacade#getSessionCart", "calls")).toBe(true);
    expect(has(inv, "java:com.acme.facades.cart.AcmeCartFacade#getSessionCart", "java:com.acme.facades.cart.DefaultCartFacade#getSessionCart", "calls")).toBe(true);
  });

  it("walks controller → facade → service → DAO through getters and XML wiring", () => {
    expect(has(inv, applyVoucher, "java:com.acme.facades.voucher.DefaultVoucherFacade#applyVoucher", "calls")).toBe(true);
    expect(has(inv, "java:com.acme.facades.voucher.DefaultVoucherFacade#applyVoucher", "java:com.acme.core.voucher.DefaultVoucherService#redeemVoucher", "calls")).toBe(true);
    expect(has(inv, "java:com.acme.core.voucher.DefaultVoucherService#redeemVoucher", "java:com.acme.core.voucher.DefaultVoucherDao#findVoucher", "calls")).toBe(true);
  });

  it("resolves view names built from nested constants, and the CMS page a controller loads", () => {
    expect(has(inv, showCart, cartJsp, "renders")).toBe(true);
    expect(has(inv, showCart, "cms-page:cartPage", "uses")).toBe(true);
  });

  it("is not fooled by braces and returns inside strings and comments", () => {
    expect(el(inv, showCart)!.endLine!).toBeLessThan(el(inv, applyVoucher)!.line);
  });

  it("maps CMS data: page → template → JSP, page → slot → component → controller and JSP", () => {
    expect(has(inv, "cms-page:cartPage", "cms-template:CartPageTemplate", "uses")).toBe(true);
    expect(has(inv, "cms-template:CartPageTemplate", cartJsp, "renders")).toBe(true);
    expect(has(inv, "cms-page:cartPage", "cms-slot:TopContentSlot-cartPage", "places")).toBe(true);
    expect(has(inv, "cms-slot:TopContentSlot-cartPage", "cms-component:CartCarousel", "places")).toBe(true);
    expect(has(inv, "cms-component:CartCarousel", "java:com.acme.storefront.controllers.cms.ProductCarouselComponentController", "uses")).toBe(true);
    expect(has(inv, "cms-component:CartCarousel", `jsp:${W}/views/responsive/cms/productcarouselcomponent.jsp`, "renders")).toBe(true);
    expect(inv.elements.filter((e) => e.kind === "cms-page").map((e) => e.id)).toEqual(["cms-page:cartPage"]);
  });

  it("links JSP tags, and forms to the endpoint they post to", () => {
    expect(has(inv, cartJsp, `jsp:${W}/tags/responsive/cart/cartItems.tag`, "includes")).toBe(true);
    expect(has(inv, cartJsp, applyVoucher, "http")).toBe(true);
    expect(el(inv, cartJsp)?.meta?.slots).toEqual(["TopContent"]);
  });

  it("connects cronjobs, business processes, listeners and populators", () => {
    expect(has(inv, "cronjob:cartCleanupCronJob", "java:com.acme.core.jobs.CartCleanupJob", "runs")).toBe(true);
    expect(el(inv, "cronjob:cartCleanupCronJob")?.meta?.schedule).toBe("0 0 3 * * ?");
    expect(has(inv, "process:order-process", "bean:sendOrderConfirmationEmail", "runs")).toBe(true);
    expect(has(inv, "bean:sendOrderConfirmationEmail", "java:com.acme.core.actions.SendOrderConfirmationEmailAction", "defines")).toBe(true);
    expect(has(inv, "java:com.acme.core.event.OrderConfirmationEventListener#onSiteEvent", "process:order-process", "runs")).toBe(true);
    expect(has(inv, "bean:cartConverter", "bean:acmeCartPopulator", "populates")).toBe(true);
  });

  it("reads the type system and extension structure", () => {
    expect(el(inv, "item:Voucher")?.meta?.attributes).toEqual(["code: java.lang.String", "redeemed: java.lang.Boolean"]);
    expect(has(inv, "ext:acmestorefront", "ext:acmefacades", "requires")).toBe(true);
  });

  it("lists code it can't read as unread, and leaves test code out", () => {
    expect(inv.files.filter((f) => f.status === "unread").map((f) => f.path)).toEqual(["hybris/bin/custom/acmecore/resources/acmecore/email/orderConfirmation.vm"]);
    expect(inv.files.some((f) => f.path.includes("testsrc"))).toBe(false);
  });

  it("doesn't call interface declarations or framework-called methods unreached", () => {
    const names = unreached(inv, allSlices(inv)).map((e) => e.name);
    expect(names).not.toContain("VoucherFacade.applyVoucher");
    expect(names).not.toContain("AcmeCartPopulator.populate");
  });

  it("draws a class-level blueprint: controller boxes carry their endpoints, interfaces fold into implementations", () => {
    const bp = buildBlueprint(inv);
    const ctl = bp.nodes.find((n) => n.name === "CartPageController")!;
    expect(ctl.entries.map((e) => e.http)).toEqual(["GET /cart", "POST /cart/voucher/apply"]);
    expect(bp.nodes.some((n) => n.kind === "interface" || n.name === "VoucherFacade")).toBe(false);
    const edge = (a: string, b: string) => bp.edges.some((e) => e.from.endsWith(a) && e.to.endsWith(b));
    expect(edge("CartPageController", "AcmeCartFacade")).toBe(true);
    expect(edge("DefaultVoucherService", "DefaultVoucherDao")).toBe(true);
    expect(edge("cartConverter", "AcmeCartPopulator")).toBe(true);
    const flow = buildBlueprint(inv, { focus: [ctl.entries[1].id] }).nodes.map((n) => n.name);
    expect(flow).toEqual(expect.arrayContaining(["CartPageController", "DefaultVoucherFacade", "DefaultVoucherService", "DefaultVoucherDao"]));
    expect(flow).not.toContain("CartCleanupJob");
  });
});

describe("React + Spring Boot inventory", () => {
  const inv = buildInventory("shop", "sha", load("shop"));
  it("lists routes and what they render", () => {
    const routes = inv.elements.filter((e) => e.kind === "route").map((e) => e.name).sort();
    expect(routes).toEqual(["/", "/cart", "/orders/:id"]);
    expect(has(inv, "route:/cart@web/src/App.tsx:14", "ts:web/src/pages/CartPage.tsx#CartPage", "renders")).toBe(true);
  });

  it("follows components, hooks and API modules to the backend endpoint", () => {
    expect(has(inv, "ts:web/src/pages/CartPage.tsx#CartPage", "ts:web/src/components/VoucherForm.tsx#VoucherForm", "renders")).toBe(true);
    expect(has(inv, "ts:web/src/pages/CartPage.tsx#CartPage", "ts:web/src/hooks/useCart.ts#useCart", "uses")).toBe(true);
    expect(has(inv, "ts:web/src/hooks/useCart.ts#useCart", "ts:web/src/api/cart.ts#getCart", "calls")).toBe(true);
    expect(has(inv, "ts:web/src/api/cart.ts#getCart@api:GET ${API}/api/cart", "ts:server/routes.ts#endpoint:GET /api/cart", "http")).toBe(true);
    expect(has(inv, "ts:server/routes.ts#endpoint:POST /api/cart/voucher", "ts:server/cart.ts#redeem", "calls")).toBe(true);
  });

  it("links a fetch in React to the Spring controller that serves it", () => {
    expect(has(inv, "ts:web/src/pages/OrderPage.tsx#OrderPage@api:GET /api/orders/${id}", "java:com.shop.orders.OrderController#getOrder", "http")).toBe(true);
    expect(has(inv, "java:com.shop.orders.OrderController#getOrder", "java:com.shop.orders.OrderService#find", "calls")).toBe(true);
  });

  it("treats schedules and message listeners as entry points", () => {
    expect(inv.entryPoints).toEqual(expect.arrayContaining(["java:com.shop.orders.OrderService#expireStaleOrders", "java:com.shop.orders.OrderService#onPayment"]));
    expect(inv.files.some((f) => /\.test\.tsx$|src\/test\//.test(f.path))).toBe(false);
  });
});

describe("Next.js routes", () => {
  const inv = buildInventory("next", "sha", [
    { path: "package.json", content: '{"dependencies":{"next":"15.0.0","react":"19.0.0"}}' },
    { path: "app/(shop)/cart/page.tsx", content: "export default function Cart() { return <div/>; }" },
    { path: "app/api/cart/[id]/route.ts", content: "export async function GET() { return Response.json({}); }\nexport async function DELETE() { return new Response(); }" },
    { path: "pages/orders/[id].tsx", content: "export default function Order() { return <p>order</p>; }" },
  ]);
  it("turns app and pages files into routes and endpoints", () => {
    expect(inv.elements.filter((e) => e.kind === "route").map((e) => e.name).sort()).toEqual(["/cart", "/orders/:id"]);
    expect(inv.elements.filter((e) => e.kind === "endpoint").map((e) => e.name).sort()).toEqual(["DELETE /api/cart/:id", "GET /api/cart/:id"]);
    expect(has(inv, "route:/cart@app/(shop)/cart/page.tsx", "ts:app/(shop)/cart/page.tsx#Cart", "renders")).toBe(true);
  });
});

describe("lexer", () => {
  it("keeps JSX apostrophes from opening strings", () => {
    const m = maskTs("const A = () => <p>Don't stop</p>;\nconst b = 'x{';\n");
    expect(m.code).toContain("<p>Don't stop</p>");
    expect(m.code).not.toContain("x{");
  });
  it("masks regex literals and templates", () => {
    const m = maskTs("const r = /[{}]/g; const t = `a ${b} {`;");
    expect(m.code.includes("{}")).toBe(false);
    expect(m.literals.map((l) => l.value)).toContain("a ${b} {");
  });
  it("humanizes code names", () => {
    expect(humanize("applyVoucher")).toBe("Apply voucher");
    expect(humanize("CartPageController")).toBe("Cart page controller");
  });
});

describe("architecture read from the code", () => {
  const inv = buildInventory("acme", "sha", load("accelerator"));
  const arch = buildArchitecture(inv, { key: "acme", source: "local", name: "acme", location: "/tmp/acme" });
  const g = arch.graph;
  const id = (label: string) => g.nodes.find((n) => n.label === label)?.id;
  const edge = (from: string, to: string) => g.edges.find((e) => e.from === id(from) && e.to === id(to));

  it("draws one box per SAP extension, from extensioninfo.xml", () => {
    expect(arch.grouping).toBe("modules");
    expect(inv.modules?.map((m) => m.name).sort()).toEqual(["acmecore", "acmefacades", "acmestorefront"]);
    for (const m of ["acmecore", "acmefacades", "acmestorefront"]) expect(id(m)).toBeTruthy();
  });

  it("only draws module arrows the code proves, in the direction the code goes", () => {
    expect(edge("acmestorefront", "acmefacades")).toBeTruthy();
    expect(edge("acmefacades", "acmecore")).toBeTruthy();
    // Core never calls the facades.
    expect(edge("acmecore", "acmefacades")).toBeUndefined();
    for (const e of g.edges) expect(e.evidence.length).toBeGreaterThan(0);
  });

  it("finds the database from the FlexibleSearch code and invents no search engine", () => {
    const db = inv.systems?.find((s) => s.id === "sys:sap-db");
    expect(db?.evidence.some((e) => e.file.endsWith("DefaultVoucherDao.java") && !/^\s*import/.test(e.snippet))).toBe(true);
    expect(edge("acmecore", "SAP Commerce database")).toBeTruthy();
    expect(inv.systems?.some((s) => s.kind === "search")).toBe(false);
    expect(g.nodes.some((n) => /test/i.test(n.label))).toBe(false);
  });

  it("links Java to the item types it queries or handles", () => {
    const toVoucher = inv.links.filter((l) => l.to === "item:Voucher" && l.from.startsWith("java:"));
    expect(toVoucher.some((l) => l.from.includes("DefaultVoucherDao"))).toBe(true);
  });
});

describe("systems and item types found in any codebase", () => {
  const src = (p: string, content: string) => ({ path: p, content });

  it("sees annotation-only usage: @Entity, @KafkaListener, @RabbitListener, @JmsListener, @FeignClient", () => {
    const inv = buildInventory("x", "sha", [
      src("svc/src/main/java/a/Order.java", "package a;\n@Entity\npublic class Order { }\n"),
      src("svc/src/main/java/a/OrderEvents.java", "package a;\npublic class OrderEvents {\n  @KafkaListener(topics = \"orders\")\n  public void on(String m) { }\n  @RabbitListener(queues = \"q\")\n  public void rabbit(String m) { }\n  @JmsListener(destination = \"d\")\n  public void jms(String m) { }\n}\n"),
      src("svc/src/main/java/a/PartnerClient.java", "package a;\n@FeignClient(name = \"partner\", url = \"https://api.partner-payments.com\")\npublic interface PartnerClient { }\n"),
    ]);
    const ids = inv.systems?.map((s) => s.id) ?? [];
    for (const id of ["sys:sql-db", "sys:kafka", "sys:rabbit", "sys:jms", "sys:http:api.partner-payments.com"]) expect(ids).toContain(id);
  });

  it("cites every module that uses a system, not just the first busy one", () => {
    const dao = (mod: string, i: number) => src(`${mod}/src/com/x/${mod}/Dao${i}.java`, `package com.x.${mod};\npublic class Dao${i} {\n  void a() { getFlexibleSearchService().search(q); }\n  void b() { getFlexibleSearchService().search(q); }\n}\n`);
    const ext = (mod: string) => src(`${mod}/extensioninfo.xml`, `<extensioninfo><extension name="${mod}"/></extensioninfo>`);
    const files = [ext("acore"), ext("zfacades"), ...Array.from({ length: 15 }, (_, i) => dao("acore", i)), dao("zfacades", 99)];
    const inv = buildInventory("x", "sha", files);
    const db = inv.systems?.find((s) => s.id === "sys:sap-db");
    expect(db?.count).toBe(32);
    const g = buildArchitecture(inv, { key: "x", source: "local", name: "x", location: "/x" }).graph;
    expect(g.edges.some((e) => e.from === "mod:zfacades" && e.to === "sys:sap-db")).toBe(true);
  });

  it("doesn't take an extension requiring solrfacetsearch as proof of Solr", () => {
    const inv = buildInventory("x", "sha", [
      src("ext/extensioninfo.xml", `<extensioninfo><extension name="ext"><requires-extension name="solrfacetsearch"/></extension></extensioninfo>`),
      src("ext/src/a/A.java", "package a;\npublic class A { }\n"),
    ]);
    expect(inv.systems?.some((s) => s.id === "sys:solr")).toBe(false);
    const on = buildInventory("x", "sha", [src("config/localextensions.xml", `<hybrisconfig><extensions><extension name='solrfacetsearch' /></extensions></hybrisconfig>`)]);
    expect(on.systems?.some((s) => s.id === "sys:solr")).toBe(true);
  });

  it("reads FlexibleSearch queries split over concatenated strings, and JOIN {Type …}", () => {
    const inv = buildInventory("x", "sha", [
      src("ext/resources/ext-items.xml", `<items><itemtypes><itemtype code="Order"/><itemtype code="OrderEntry"/></itemtypes></items>`),
      src("ext/src/a/OrderDao.java", 'package a;\npublic class OrderDao {\n  public void find() {\n    String q = "SELECT {o.pk} " +\n      "FROM {Order AS o " +\n      "LEFT JOIN {OrderEntry AS e} ON {e.order} = {o.pk}}";\n  }\n}\n'),
    ]);
    const to = inv.links.filter((l) => l.from.startsWith("java:a.OrderDao")).map((l) => l.to);
    expect(to).toContain("item:Order");
    expect(to).toContain("item:OrderEntry");
  });
});

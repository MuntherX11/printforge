import { previewPricingLines } from '../orders/pricing-preview.controller';
import { plateRowsOf } from '../products/plate-rows';
import { resolveInConfig } from './bom-resolve';
import { BomResolverService } from './bom-resolver.service';
import { toProductConfig } from './catalog-config';
import { assemblyChargeOf, computeCostVersion, marginPctOf, printerOf } from './pricing-core';
import { PricingService, type LineInput } from './pricing.service';
import { SETTINGS } from './__fixtures__/box-product';
import { OPT, PRODUCT_ID, resolverPrisma, sardineRow, type FixtureRow } from './__fixtures__/sardine-tin';

/**
 * The hand-work charge (v2.20.0, owner decisions final): a product with parts
 * (ProductPart rows) costs `assemblyChargePerUnit` more a unit — added to
 * every computed price after the markup, as it is. Prices typed by hand never
 * change. Floors and margins count the charge on both sides.
 */

const CHARGE = 0.01;

function withParts(): FixtureRow {
  const row = sardineRow();
  row.parts = [{ partId: 'ring', quantity: 1, part: { name: 'Key ring', unitCost: 0.05, isActive: true, stockQty: 100 } }];
  return row;
}

function setup(row: FixtureRow, charge: number | undefined) {
  const prisma: any = resolverPrisma([row], {
    priceTier: { findMany: jest.fn(async () => [{ minQty: 25, unitPrice: 1.2 }]) },
    variantPriceTier: { findMany: jest.fn(async () => []) },
  });
  const costing: any = { loadSettings: jest.fn(async () => ({ ...SETTINGS, assemblyChargePerUnit: charge })) };
  const resolver = new BomResolverService(prisma);
  return { prisma, resolver, svc: new PricingService(prisma, resolver, costing) };
}

const line = (o: Partial<LineInput> = {}): LineInput => ({ productId: PRODUCT_ID, sizeOptionId: null, colourOptionId: null, quantity: 5, ...o });
const written = (prisma: any) => [
  prisma.product.update.mock.calls[0][0].data.basePrice,
  prisma.productVariant.update.mock.calls[0][0].data.basePrice,
];

describe('which products are charged', () => {
  it('only a product with parts, only a positive finite charge', () => {
    expect(assemblyChargeOf({ parts: [{} as any] }, { assemblyChargePerUnit: 0.0104 })).toBe(0.01);
    expect(assemblyChargeOf({ parts: [] }, { assemblyChargePerUnit: 0.5 })).toBe(0);
    expect(assemblyChargeOf({ parts: [{} as any] }, {})).toBe(0);
    expect(assemblyChargeOf({ parts: [{} as any] }, { assemblyChargePerUnit: Number.NaN })).toBe(0);
  });
});

describe('computed prices', () => {
  it('base and size prices of a product with parts: today\'s price + the charge, never multiplied by the markup', async () => {
    const before = setup(withParts(), 0);
    await before.svc.recalcPricing(PRODUCT_ID);
    const after = setup(withParts(), CHARGE);
    await after.svc.recalcPricing(PRODUCT_ID);
    const [b0, b1] = written(before.prisma);
    const [a0, a1] = written(after.prisma);
    expect(a0).toBeCloseTo(b0 + CHARGE, 6);
    expect(a1).toBeCloseTo(b1 + CHARGE, 6);
  });

  it('a product without parts is not charged', async () => {
    const plain = setup(sardineRow(), 0);
    await plain.svc.recalcPricing(PRODUCT_ID);
    const charged = setup(sardineRow(), CHARGE);
    await charged.svc.recalcPricing(PRODUCT_ID);
    expect(written(charged.prisma)).toEqual(written(plain.prisma));
  });

  it('the price on the product page carries the charge, and says how much of it is hand work', async () => {
    const before = await setup(withParts(), 0).svc.optionCost(PRODUCT_ID, null, null);
    const after = await setup(withParts(), CHARGE).svc.optionCost(PRODUCT_ID, null, null);
    expect(after.computedPrice!).toBeCloseTo(before.computedPrice! + CHARGE, 6);
    expect(after.assemblyCharge).toBe(CHARGE);
    expect(before.assemblyCharge).toBe(0);
    // A colour pair still has no price.
    expect((await setup(withParts(), CHARGE).svc.optionCost(PRODUCT_ID, null, OPT.red)).computedPrice).toBeNull();
  });

  it('a price stored with the charge reads as up to date, and its margin as before the charge', async () => {
    const row = withParts();
    const zero = await setup(row, 0).svc.optionCost(PRODUCT_ID, null, null);
    row.basePrice = zero.computedPrice!;
    const old = await setup(row, 0).svc.optionCost(PRODUCT_ID, null, null);
    const charged = withParts();
    charged.basePrice = Math.round((zero.computedPrice! + CHARGE) * 1000) / 1000;
    const now = await setup(charged, CHARGE).svc.optionCost(PRODUCT_ID, null, null);
    expect(now.priceUpToDate).toBe(true);
    expect(now.marginPct).toBe(old.marginPct);
  });
});

describe('prices typed by hand and order lines', () => {
  it('a manual line price is never changed; the floor counts the hand work', async () => {
    const plain = (await setup(withParts(), 0).svc.resolveLines([line({ priceOverride: true, unitPrice: 0.9 })], { audience: 'STAFF' }))[0];
    const r = (await setup(withParts(), CHARGE).svc.resolveLines([line({ priceOverride: true, unitPrice: 0.9 })], { audience: 'STAFF' }))[0];
    expect(r).toMatchObject({ unitPrice: 0.9, priceSource: 'MANUAL' });
    expect(r.floor!).toBeCloseTo(plain.floor! + CHARGE, 6);
  });

  it('a tier price typed by hand stays as it was typed', async () => {
    const r = (await setup(withParts(), CHARGE).svc.resolveLines([line({ quantity: 30 })], { audience: 'STAFF' }))[0];
    expect(r).toMatchObject({ unitPrice: 1.2, priceSource: 'TIER' });
  });

  it('the list price is what is stored: a line uses the repriced base price as it is', async () => {
    const row = withParts();
    row.basePrice = 1.234;
    const r = (await setup(row, CHARGE).svc.resolveLines([line()], { audience: 'STAFF' }))[0];
    expect(r).toMatchObject({ unitPrice: 1.234, priceSource: 'BASE' });
  });

  it('adding the charge to price and floor alike never turns an ok price into BELOW_COST or THIN_MARGIN', async () => {
    const zero = await setup(withParts(), 0).svc.optionCost(PRODUCT_ID, null, null);
    const row0 = withParts();
    row0.basePrice = zero.computedPrice!;
    const before = (await setup(row0, 0).svc.resolveLines([line()], { audience: 'STAFF' }))[0];
    const row1 = withParts();
    row1.basePrice = Math.round((zero.computedPrice! + CHARGE) * 1000) / 1000;
    const after = (await setup(row1, CHARGE).svc.resolveLines([line()], { audience: 'STAFF' }))[0];
    expect(after.warnings.map((w) => w.code)).toEqual(before.warnings.map((w) => w.code));
    expect(after.unitPrice - after.floor!).toBeCloseTo(before.unitPrice - before.floor!, 6);
  });

  it('a manual price that does not cover the hand work is below cost', async () => {
    const plain = (await setup(withParts(), 0).svc.resolveLines([line({ quantity: 200 })], { audience: 'STAFF' }))[0];
    const exactly = Math.round(plain.floor! * 1000) / 1000;
    const r = (await setup(withParts(), 0.5).svc.resolveLines([line({ quantity: 200, priceOverride: true, unitPrice: exactly })], { audience: 'STAFF' }))[0];
    expect(r.warnings.map((w) => w.code)).toContain('BELOW_COST');
  });
});

describe('margins, floors and the cost version', () => {
  it('the margin of the printed part: the charge off the price and counted as cost', () => {
    expect(marginPctOf(1.01, 0.5, 0.01)).toBe(50);
    expect(marginPctOf(1, 0.5, 0)).toBe(50);
    expect(marginPctOf(0.01, 0, 0.01)).toBeNull();
    expect(marginPctOf(null, 0.5, 0)).toBeNull();
  });

  it('the bulk floor counts the hand work at what it is charged', async () => {
    const a = await setup(withParts(), 0).svc.bulkFloor(PRODUCT_ID, null, [1, 25]);
    const b = await setup(withParts(), CHARGE).svc.bulkFloor(PRODUCT_ID, null, [1, 25]);
    b.bands.forEach((band, i) => {
      expect(band.worstUnitCost).toBeCloseTo(a.bands[i].worstUnitCost + CHARGE, 6);
      expect(band.unitCostAtMin).toBeCloseTo(a.bands[i].unitCostAtMin + CHARGE, 6);
    });
    expect(b.unitCostAtOne!).toBeCloseTo(a.unitCostAtOne! + CHARGE, 6);
  });

  it('cell margins do not move when the stored price carries the charge', async () => {
    const zero = await setup(withParts(), 0).svc.optionCost(PRODUCT_ID, null, null);
    const row0 = withParts();
    row0.basePrice = zero.computedPrice!;
    const row1 = withParts();
    row1.basePrice = Math.round((zero.computedPrice! + CHARGE) * 1000) / 1000;
    const a = (await setup(row0, 0).svc.cellCosts(PRODUCT_ID)).cells[0];
    const b = (await setup(row1, CHARGE).svc.cellCosts(PRODUCT_ID)).cells[0];
    expect(b.marginPct).toBe(a.marginPct);
  });

  it('the charge changes the cost version of a product with parts only', () => {
    const parts = toProductConfig(withParts() as any);
    const none = toProductConfig(sardineRow() as any);
    expect(computeCostVersion(parts, { ...SETTINGS, assemblyChargePerUnit: 0.02 })).not.toBe(computeCostVersion(parts, { ...SETTINGS, assemblyChargePerUnit: 0.01 }));
    expect(computeCostVersion(none, { ...SETTINGS, assemblyChargePerUnit: 0.02 })).toBe(computeCostVersion(none, SETTINGS));
  });
});

describe('every margin follows one rule: (price − charge − cost) / (price − charge)', () => {
  it('the order-line price preview', async () => {
    // A typed price of 1.000 with a 0.050 charge has the margin a typed 0.950 has without one.
    const a = setup(withParts(), 0.05);
    const b = setup(withParts(), 0);
    const [withCharge] = (await previewPricingLines(a.svc, a.resolver, { lines: [{ productId: PRODUCT_ID, quantity: 5, priceOverride: true, unitPrice: 1 }] })).lines;
    const [without] = (await previewPricingLines(b.svc, b.resolver, { lines: [{ productId: PRODUCT_ID, quantity: 5, priceOverride: true, unitPrice: 0.95 }] })).lines;
    expect(withCharge.unitCostFloor!).toBeCloseTo(without.unitCostFloor! + 0.05, 6);
    expect(withCharge.marginPct).toBe(without.marginPct);
    expect(withCharge.marginPct).toBe(marginPctOf(1, withCharge.unitCostFloor! - 0.05, 0.05));
  });

  it('the plate list of a product page', () => {
    const config = toProductConfig(withParts() as any);
    const input = (listPrice: number, assemblyCharge?: number) => ({
      bom: resolveInConfig(config, null, null), componentId: config.components[0].id,
      own: { printMinutes: 30, grams: 10, file: null, slicedFor: null }, layouts: [], files: new Map(),
      listPrice, tiers: [], settings: SETTINGS, pricingPrinter: printerOf(config), printers: [], assemblyCharge,
    });
    const [charged] = plateRowsOf(input(1.05, 0.05));
    const [plain] = plateRowsOf(input(1));
    expect(charged.marginPct).toBe(plain.marginPct);
    expect(charged.marginPct).toBe(marginPctOf(1.05, charged.costPerUnit!, 0.05));
  });
});

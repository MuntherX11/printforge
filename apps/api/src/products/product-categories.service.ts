import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { requiredNumber } from '../common/utils/validate-number';
import { asBody, stripHtml } from './product-input';

/**
 * Product categories (Bookmark, Keychain, Frame...). A product has at most one;
 * none means "Uncategorised". Deleting a category un-files its products
 * (onDelete: SetNull) and never deletes a product.
 */

export const CATEGORY_NAME_MAX = 60;
export const ASSIGN_MAX = 500;

export interface CategoryRow { id: string; name: string; sortOrder: number; productCount: number }
export interface CategoryList { categories: CategoryRow[]; uncategorised: number; total: number }

const has = (b: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;

export function parseCategoryName(raw: unknown): string {
  if (typeof raw !== 'string') throw new BadRequestException('Category name is required');
  const s = stripHtml(raw).replace(/\s+/g, ' ');
  if (!s) throw new BadRequestException('Category name is required');
  if (s.length > CATEGORY_NAME_MAX) throw new BadRequestException(`Category name must be at most ${CATEGORY_NAME_MAX} characters`);
  return s;
}

function parseId(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 64) throw new BadRequestException(`"${field}" must be an id`);
  return raw.trim();
}

/** `categoryId` on a product body: '' / null → null (uncategorised). */
export function parseCategoryRef(raw: unknown): string | null {
  return raw === null || raw === '' ? null : parseId(raw, 'categoryId');
}

export function parseCategoryPatch(raw: unknown): { name?: string; sortOrder?: number } {
  const b = asBody(raw);
  const out: { name?: string; sortOrder?: number } = {};
  if (has(b, 'name')) out.name = parseCategoryName(b.name);
  if (has(b, 'sortOrder')) out.sortOrder = requiredNumber(b.sortOrder, 'sortOrder', { min: 0, max: 10_000, integer: true });
  return out;
}

export function parseAssign(raw: unknown): { categoryId: string | null; productIds: string[] } {
  const b = asBody(raw);
  if (!has(b, 'categoryId')) throw new BadRequestException('"categoryId" is required (null to un-file)');
  if (!Array.isArray(b.productIds) || b.productIds.length < 1 || b.productIds.length > ASSIGN_MAX) {
    throw new BadRequestException(`productIds must have 1 to ${ASSIGN_MAX} entries`);
  }
  return { categoryId: parseCategoryRef(b.categoryId), productIds: [...new Set(b.productIds.map((x) => parseId(x, 'productIds')))] };
}

/** `?category=` on the product list: absent / 'all' → every product, 'none' → uncategorised, else an id. */
export function categoryWhere(raw: unknown): { categoryId?: string | null } {
  if (raw === undefined || raw === null || raw === '' || raw === 'all') return {};
  if (raw === 'none') return { categoryId: null };
  return { categoryId: parseId(raw, 'category') };
}

@Injectable()
export class ProductCategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<CategoryList> {
    const [rows, uncategorised, total] = await Promise.all([
      this.prisma.productCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { _count: { select: { products: true } } },
      }),
      this.prisma.product.count({ where: { categoryId: null } }),
      this.prisma.product.count(),
    ]);
    return {
      categories: rows.map((r: any) => ({ id: r.id, name: r.name, sortOrder: r.sortOrder, productCount: r._count.products })),
      uncategorised,
      total,
    };
  }

  async create(body: unknown): Promise<CategoryRow> {
    const name = parseCategoryName(asBody(body).name);
    await this.assertNameFree(name);
    const r = await this.prisma.productCategory.create({ data: { name } });
    return { id: r.id, name: r.name, sortOrder: r.sortOrder, productCount: 0 };
  }

  async update(id: string, body: unknown): Promise<CategoryRow> {
    const input = parseCategoryPatch(body);
    await this.get(id);
    if (input.name) await this.assertNameFree(input.name, id);
    if (Object.keys(input).length) await this.prisma.productCategory.update({ where: { id }, data: input });
    const r: any = await this.prisma.productCategory.findUnique({ where: { id }, include: { _count: { select: { products: true } } } });
    return { id: r.id, name: r.name, sortOrder: r.sortOrder, productCount: r._count.products };
  }

  /** Products in it become uncategorised; none are deleted. */
  async remove(id: string): Promise<{ deleted: true; uncategorised: number }> {
    await this.get(id);
    return this.prisma.$transaction(async (tx: any) => {
      const { count } = await tx.product.updateMany({ where: { categoryId: id }, data: { categoryId: null } });
      await tx.productCategory.delete({ where: { id } });
      return { deleted: true as const, uncategorised: count };
    });
  }

  /** Move products into a category (or out of all, with null). Unknown product ids → 400 naming how many. */
  async assign(body: unknown): Promise<{ moved: number }> {
    const { categoryId, productIds } = parseAssign(body);
    if (categoryId) await this.get(categoryId);
    const found = await this.prisma.product.count({ where: { id: { in: productIds } } });
    if (found !== productIds.length) throw new BadRequestException(`${productIds.length - found} of the products no longer exist — reload the page`);
    const { count } = await this.prisma.product.updateMany({ where: { id: { in: productIds } }, data: { categoryId } });
    return { moved: count };
  }

  /** For product create/patch: a category id that does not exist is a 400. */
  async assertExists(id: string | null | undefined): Promise<void> {
    if (!id) return;
    const r = await this.prisma.productCategory.findUnique({ where: { id }, select: { id: true } });
    if (!r) throw new BadRequestException('Unknown category');
  }

  private async get(id: string) {
    const r = await this.prisma.productCategory.findUnique({ where: { id }, select: { id: true } });
    if (!r) throw new NotFoundException('Category not found');
    return r;
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const clash = await this.prisma.productCategory.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { name: true },
    });
    if (clash) throw new ConflictException(`A category named "${clash.name}" already exists`);
  }
}

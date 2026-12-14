import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { categoryWhere, parseAssign, parseCategoryName, ProductCategoriesService } from './product-categories.service';
import { parseProductCreate, parseProductPatch } from './product-input';

function mockPrisma(over: Record<string, any> = {}) {
  const prisma: any = {
    productCategory: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue({ id: 'c1', name: 'Keychain', sortOrder: 0, _count: { products: 2 } }),
      create: jest.fn(async ({ data }: any) => ({ id: 'new', sortOrder: 0, ...data })),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    product: {
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    ...over,
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  return prisma;
}

describe('product categories — input', () => {
  it('trims, collapses spaces and strips HTML from a name', () => {
    expect(parseCategoryName('  Key   <b>chain</b> ')).toBe('Key chain');
  });

  it('rejects blank, non-text and over-long names', () => {
    expect(() => parseCategoryName('   ')).toThrow(BadRequestException);
    expect(() => parseCategoryName(5)).toThrow(BadRequestException);
    expect(() => parseCategoryName('x'.repeat(61))).toThrow(BadRequestException);
  });

  it('list filter: absent/all = every product, none = uncategorised, else an id', () => {
    expect(categoryWhere(undefined)).toEqual({});
    expect(categoryWhere('all')).toEqual({});
    expect(categoryWhere('none')).toEqual({ categoryId: null });
    expect(categoryWhere('c1')).toEqual({ categoryId: 'c1' });
    expect(() => categoryWhere('x'.repeat(65))).toThrow(BadRequestException);
  });

  it('assign needs categoryId (null allowed) and 1–500 product ids, deduplicated', () => {
    expect(parseAssign({ categoryId: null, productIds: ['a', 'a', 'b'] })).toEqual({ categoryId: null, productIds: ['a', 'b'] });
    expect(() => parseAssign({ productIds: ['a'] })).toThrow(BadRequestException);
    expect(() => parseAssign({ categoryId: 'c1', productIds: [] })).toThrow(BadRequestException);
    expect(() => parseAssign({ categoryId: 'c1', productIds: Array.from({ length: 501 }, (_, i) => `p${i}`) })).toThrow(BadRequestException);
  });

  it('product create/patch carry categoryId; "" means uncategorised', () => {
    expect(parseProductCreate({ name: 'Tag', categoryId: 'c1' }).categoryId).toBe('c1');
    expect(parseProductCreate({ name: 'Tag' }).categoryId).toBeNull();
    expect(parseProductPatch({ categoryId: '' })).toEqual({ categoryId: null });
    expect(parseProductPatch({ name: 'x' })).not.toHaveProperty('categoryId');
  });
});

describe('ProductCategoriesService', () => {
  it('lists categories with counts, plus uncategorised and total', async () => {
    const prisma = mockPrisma();
    prisma.productCategory.findMany.mockResolvedValue([{ id: 'c1', name: 'Keychain', sortOrder: 0, _count: { products: 3 } }]);
    prisma.product.count.mockImplementation(async (a?: any) => (a?.where ? 2 : 5));
    await expect(new ProductCategoriesService(prisma).list()).resolves.toEqual({
      categories: [{ id: 'c1', name: 'Keychain', sortOrder: 0, productCount: 3 }],
      uncategorised: 2,
      total: 5,
    });
  });

  it('a duplicate name (any case) is a 409', async () => {
    const prisma = mockPrisma();
    prisma.productCategory.findFirst.mockResolvedValue({ name: 'Keychain' });
    await expect(new ProductCategoriesService(prisma).create({ name: 'keychain' })).rejects.toThrow(ConflictException);
    expect(prisma.productCategory.create).not.toHaveBeenCalled();
  });

  it('delete un-files its products before deleting the category', async () => {
    const prisma = mockPrisma();
    prisma.product.updateMany.mockResolvedValue({ count: 4 });
    await expect(new ProductCategoriesService(prisma).remove('c1')).resolves.toEqual({ deleted: true, uncategorised: 4 });
    expect(prisma.product.updateMany).toHaveBeenCalledWith({ where: { categoryId: 'c1' }, data: { categoryId: null } });
    expect(prisma.productCategory.delete).toHaveBeenCalledWith({ where: { id: 'c1' } });
  });

  it('assign moves the products; a missing product is a 400 and nothing moves', async () => {
    const prisma = mockPrisma();
    prisma.product.count.mockResolvedValue(2);
    prisma.product.updateMany.mockResolvedValue({ count: 2 });
    const svc = new ProductCategoriesService(prisma);
    await expect(svc.assign({ categoryId: 'c1', productIds: ['a', 'b'] })).resolves.toEqual({ moved: 2 });
    expect(prisma.product.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['a', 'b'] } }, data: { categoryId: 'c1' } });

    prisma.product.updateMany.mockClear();
    prisma.product.count.mockResolvedValue(1);
    await expect(svc.assign({ categoryId: 'c1', productIds: ['a', 'b'] })).rejects.toThrow(BadRequestException);
    expect(prisma.product.updateMany).not.toHaveBeenCalled();
  });

  it('assign to an unknown category is a 404', async () => {
    const prisma = mockPrisma();
    prisma.productCategory.findUnique.mockResolvedValue(null);
    await expect(new ProductCategoriesService(prisma).assign({ categoryId: 'gone', productIds: ['a'] })).rejects.toThrow(NotFoundException);
  });
});

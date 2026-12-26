import { and, asc, count, eq, ne, sql } from 'drizzle-orm';

import { DEFAULT_CATEGORY_COLOR, MAX_CATEGORIES_PER_USER } from '@calley/shared';

import { db } from '../db';
import { calendarCategories, eventExceptions, events, tasks } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { sseService } from './sse.service';

import type { CreateCategoryInput, UpdateCategoryInput } from '@calley/shared';

// ─── Types ──────────────────────────────────────────────────────────

interface CategoryRow {
  id: string;
  userId: string;
  name: string;
  color: string;
  isDefault: boolean;
  visible: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

interface CategoryResponse {
  id: string;
  userId: string;
  name: string;
  color: string;
  isDefault: boolean;
  visible: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

// ─── Helpers ────────────────────────────────────────────────────────

/** Postgres SQLSTATE for `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || !err) return false;
  if ('code' in err && err.code === UNIQUE_VIOLATION) return true;
  return err instanceof Error && err.cause !== undefined && isUniqueViolation(err.cause);
}

function toCategoryResponse(row: CategoryRow): CategoryResponse {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    color: row.color,
    isDefault: row.isDefault,
    visible: row.visible,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── Service ────────────────────────────────────────────────────────

export class CategoryService {
  /**
   * List all categories for a user, sorted by sortOrder.
   */
  async listCategories(userId: string): Promise<CategoryResponse[]> {
    const rows = await db.query.calendarCategories.findMany({
      where: eq(calendarCategories.userId, userId),
      orderBy: [asc(calendarCategories.sortOrder), asc(calendarCategories.createdAt)],
    });

    return rows.map((r) => toCategoryResponse(r as CategoryRow));
  }

  /**
   * Create a new category for a user.
   * Validates name uniqueness per user and enforces max 20 categories.
   */
  async createCategory(userId: string, data: CreateCategoryInput): Promise<CategoryResponse> {
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`);
      const [stats] = await tx
        .select({
          value: count(),
          maxSort: sql<number>`COALESCE(MAX(${calendarCategories.sortOrder}), -1)`,
        })
        .from(calendarCategories)
        .where(eq(calendarCategories.userId, userId));
      if (stats.value >= MAX_CATEGORIES_PER_USER) {
        throw new AppError(
          422,
          'CONFLICT',
          `Maximum of ${MAX_CATEGORIES_PER_USER} categories allowed`,
        );
      }

      const [row] = await tx
        .insert(calendarCategories)
        .values({
          userId,
          name: data.name,
          color: data.color,
          isDefault: false,
          sortOrder: stats.maxSort + 1,
        })
        .onConflictDoNothing({ target: [calendarCategories.userId, calendarCategories.name] })
        .returning();
      if (!row) throw new AppError(409, 'CONFLICT', 'A category with this name already exists');
      return row;
    });

    logger.info({ userId, categoryId: created.id }, 'Category created');
    sseService.emit(userId, 'category:updated', { id: created.id });

    return toCategoryResponse(created as CategoryRow);
  }

  /**
   * Update an existing category. Validates ownership.
   */
  async updateCategory(
    userId: string,
    categoryId: string,
    data: UpdateCategoryInput,
  ): Promise<CategoryResponse> {
    const category = await db.query.calendarCategories.findFirst({
      where: and(eq(calendarCategories.id, categoryId), eq(calendarCategories.userId, userId)),
    });

    if (!category) {
      throw new AppError(404, 'NOT_FOUND', 'Category not found');
    }

    // Check name uniqueness if name is being changed
    if (data.name !== undefined && data.name !== category.name) {
      const existing = await db.query.calendarCategories.findFirst({
        where: and(
          eq(calendarCategories.userId, userId),
          eq(calendarCategories.name, data.name),
          ne(calendarCategories.id, categoryId),
        ),
      });

      if (existing) {
        throw new AppError(409, 'CONFLICT', 'A category with this name already exists');
      }
    }

    let updated: typeof calendarCategories.$inferSelect | undefined;
    try {
      [updated] = await db
        .update(calendarCategories)
        .set({
          ...(data.name !== undefined && { name: data.name }),
          ...(data.color !== undefined && { color: data.color }),
          ...(data.visible !== undefined && { visible: data.visible }),
          ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
          updatedAt: new Date(),
        })
        .where(and(eq(calendarCategories.id, categoryId), eq(calendarCategories.userId, userId)))
        .returning();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(409, 'CONFLICT', 'A category with this name already exists');
      }
      throw err;
    }

    if (!updated) {
      throw new AppError(404, 'NOT_FOUND', 'Category not found');
    }

    logger.info({ userId, categoryId }, 'Category updated');

    const response = toCategoryResponse(updated as CategoryRow);

    sseService.emit(userId, 'category:updated', {
      id: response.id,
      name: response.name,
      color: response.color,
      visible: response.visible,
    });

    return response;
  }

  /**
   * Delete a category. Cannot delete the default category.
   * Reassigns all events and tasks from the deleted category
   * to the user's default category.
   */
  async deleteCategory(userId: string, categoryId: string): Promise<void> {
    const category = await db.query.calendarCategories.findFirst({
      where: and(eq(calendarCategories.id, categoryId), eq(calendarCategories.userId, userId)),
    });

    if (!category) {
      throw new AppError(404, 'NOT_FOUND', 'Category not found');
    }

    if (category.isDefault) {
      throw new AppError(422, 'FORBIDDEN', 'Cannot delete the default category');
    }

    // Find the user's default category for reassignment
    const defaultCategory = await db.query.calendarCategories.findFirst({
      where: and(eq(calendarCategories.userId, userId), eq(calendarCategories.isDefault, true)),
    });

    if (!defaultCategory) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Default category not found');
    }

    await db.transaction(async (tx) => {
      // Reassign events to default category.
      // Soft-deleted rows are included on purpose: they still hold the category
      // foreign key, which is ON DELETE RESTRICT, so leaving them behind would
      // abort the DELETE below with a foreign-key violation.
      await tx
        .update(events)
        .set({ categoryId: defaultCategory.id, updatedAt: new Date() })
        .where(and(eq(events.userId, userId), eq(events.categoryId, categoryId)));

      // Individually edited occurrences can name a category of their own.
      await tx
        .update(eventExceptions)
        .set({
          overrides: sql`${eventExceptions.overrides} || jsonb_build_object('categoryId', ${defaultCategory.id}::text)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(eventExceptions.userId, userId),
            sql`${eventExceptions.overrides}->>'categoryId' = ${categoryId}`,
          ),
        );

      // Reassign tasks to default category (same reasoning as events above)
      await tx
        .update(tasks)
        .set({ categoryId: defaultCategory.id, updatedAt: new Date() })
        .where(and(eq(tasks.userId, userId), eq(tasks.categoryId, categoryId)));

      // Delete the category
      await tx
        .delete(calendarCategories)
        .where(and(eq(calendarCategories.id, categoryId), eq(calendarCategories.userId, userId)));
    });

    logger.info(
      { userId, categoryId, reassignedTo: defaultCategory.id },
      'Category deleted, items reassigned to default',
    );

    sseService.emit(userId, 'category:deleted', { id: categoryId });
  }

  /**
   * Create the default "Personal" category for a new user.
   * Called during signup.
   */
  async createDefaultCategory(userId: string): Promise<CategoryResponse> {
    const [created] = await db
      .insert(calendarCategories)
      .values({
        userId,
        name: 'Personal',
        color: DEFAULT_CATEGORY_COLOR,
        isDefault: true,
        sortOrder: 0,
      })
      .returning();

    return toCategoryResponse(created as CategoryRow);
  }
}

export const categoryService = new CategoryService();

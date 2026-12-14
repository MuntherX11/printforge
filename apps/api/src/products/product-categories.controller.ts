import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { StaffGuard } from '../auth/guards/staff.guard';
import { ProductCategoriesService } from './product-categories.service';

/** Product categories. Reads are staff; writes are ADMIN or OPERATOR, like product edits. */
@Controller('product-categories')
@UseGuards(JwtAuthGuard)
export class ProductCategoriesController {
  constructor(private readonly categories: ProductCategoriesService) {}

  @Get()
  @UseGuards(StaffGuard)
  list() {
    return this.categories.list();
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'OPERATOR')
  create(@Body() body: unknown) {
    return this.categories.create(body);
  }

  /** Declared before :id so "assignments" is never read as an id. */
  @Put('assignments')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'OPERATOR')
  assign(@Body() body: unknown) {
    return this.categories.assign(body);
  }

  @Patch(':id')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'OPERATOR')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.categories.update(id, body);
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'OPERATOR')
  remove(@Param('id') id: string) {
    return this.categories.remove(id);
  }
}

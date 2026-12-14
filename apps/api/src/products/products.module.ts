import { forwardRef, Module } from '@nestjs/common';
import { CatalogCoreModule } from '../catalog-core/catalog-core.module';
import { ChunkUploadsModule } from '../chunk-uploads/chunk-uploads.module';
import { CostingModule } from '../costing/costing.module';
import { FileParserModule } from '../file-parser/file-parser.module';
import { PartsModule } from '../parts/parts.module';
import { SliceModule } from '../slice/slice.module';
import { ColourSlotsController } from './colour-slots.controller';
import { ColourSlotsService } from './colour-slots.service';
import { ComponentFromModelService } from './component-from-model.service';
import { ProductCategoriesController } from './product-categories.controller';
import { ProductCategoriesService } from './product-categories.service';
import { ProductComponentsService } from './product-components.service';
import { ProductImageBackfillService } from './product-image-backfill.service';
import { ProductImagesController } from './product-images.controller';
import { ProductImagesService } from './product-images.service';
import { ProductImportsController } from './product-imports.controller';
import { OptionConversionService } from './option-conversion.service';
import { PlateFilesService } from './plate-files.service';
import { PlateLayoutBackfillService } from './plate-layout-backfill.service';
import { PlateLayoutsController } from './plate-layouts.controller';
import { PlateLayoutsService } from './plate-layouts.service';
import { ProductOnboardingService } from './product-onboarding.service';
import { ProductSourcesController } from './product-sources.controller';
import { ProductSourcesService } from './product-sources.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { VariantsController } from './variants.controller';
import { VariantsService } from './variants.service';

@Module({
  // SliceModule imports this module for the plate services and is imported back for the validation slice (forwardRef both ways).
  imports: [CostingModule, FileParserModule, PartsModule, ChunkUploadsModule, CatalogCoreModule, forwardRef(() => SliceModule)],
  controllers: [
    ProductsController, ProductImagesController, VariantsController, ColourSlotsController, ProductImportsController, PlateLayoutsController,
    ProductSourcesController, ProductCategoriesController,
  ],
  providers: [
    ProductsService, ProductComponentsService, VariantsService, ColourSlotsService,
    ProductOnboardingService, ProductImagesService, ProductImageBackfillService, PlateLayoutsService, PlateLayoutBackfillService,
    OptionConversionService, PlateFilesService, ProductSourcesService, ComponentFromModelService, ProductCategoriesService,
  ],
  exports: [ProductsService, ProductImagesService, ProductComponentsService, PlateLayoutsService, PlateFilesService],
})
export class ProductsModule {}

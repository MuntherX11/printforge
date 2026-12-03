import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { readScheduleSettings, SCHEDULE_SETTINGS_KEY } from '../schedule/schedule-settings';
import {
  CostBreakdown,
  MultiColorCostBreakdown,
  MultiColorEstimateInput,
  ColorCostDetail,
  PurgeTransition,
  EstimatePlatesDto,
  EstimatePlatesResult,
  PlateCostResult,
} from '@printforge/types';

/**
 * The cost settings, read once per request (spec §0.2 "Settings read once").
 * thinMarginPercent is optional in Settings (no UI); default 20.
 */
export interface CostSettings {
  overheadPercent: number;
  purgeWasteGrams: number;
  electricityRateKwh: number;
  machineHourlyRate: number;
  markupMultiplier: number;
  thinMarginPercent: number;
  /**
   * v2.20.0: what a customer pays per unit for the hand work of a product with parts
   * (Settings › Production). Added to such a product's computed price after the markup.
   * Absent = 0.
   */
  assemblyChargePerUnit?: number;
}

const COST_SETTING_DEFAULTS = {
  overhead_percent: 15,
  purge_waste_grams: 5,
  electricity_rate_kwh: 0.025,
  machine_hourly_rate: 0.4,
  markup_multiplier: 2.5,
  thin_margin_percent: 20,
} as const;

@Injectable()
export class CostingService {
  private readonly logger = new Logger(CostingService.name);

  constructor(
    private prisma: PrismaService,
    private readonly settingsService: SettingsService,
  ) {}

  /**
   * Calculate luminance from hex color (0 = black, 1 = white).
   * Used to estimate purge waste — dark→light transitions need more purging.
   */
  private hexToLuminance(hex: string): number {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return 0.5; // default mid-gray
    const r = parseInt(clean.substring(0, 2), 16) / 255;
    const g = parseInt(clean.substring(2, 4), 16) / 255;
    const b = parseInt(clean.substring(4, 6), 16) / 255;
    // Relative luminance per sRGB
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /**
   * Calculate purge waste grams for a color transition.
   * Dark-to-light transitions need more purging than light-to-dark.
   * Base: purge_waste_grams setting. Multiplier: 1x–2.5x based on luminance jump.
   */
  private calculateTransitionPurge(
    fromHex: string | undefined,
    toHex: string | undefined,
    basePurgeGrams: number,
  ): number {
    if (!fromHex || !toHex) return basePurgeGrams;
    const fromLum = this.hexToLuminance(fromHex);
    const toLum = this.hexToLuminance(toHex);
    const lumDiff = toLum - fromLum;
    // dark→light (positive diff) = more purge (up to 2.5x)
    // light→dark (negative diff) = less purge (down to 0.7x)
    const multiplier = lumDiff > 0
      ? 1 + lumDiff * 1.5   // max: 1 + 1*1.5 = 2.5x
      : 1 + lumDiff * 0.3;  // min: 1 + (-1)*0.3 = 0.7x
    return basePurgeGrams * Math.max(0.5, multiplier);
  }

  /**
   * Load every cost setting once. Unparseable values fall back to the default,
   * so a typo in Settings never turns a price into NaN. thin_margin_percent must
   * be 0-100; anything else uses 20 and logs one warning.
   */
  async loadSettings(): Promise<CostSettings> {
    const read = async (key: keyof typeof COST_SETTING_DEFAULTS) => {
      const raw = await this.settingsService.get(key, String(COST_SETTING_DEFAULTS[key]));
      const n = parseFloat(raw);
      return Number.isFinite(n) ? n : null;
    };
    const [overhead, purge, electricity, machine, markup, thin, production] = await Promise.all([
      read('overhead_percent'),
      read('purge_waste_grams'),
      read('electricity_rate_kwh'),
      read('machine_hourly_rate'),
      read('markup_multiplier'),
      read('thin_margin_percent'),
      this.settingsService.get(SCHEDULE_SETTINGS_KEY, ''),
    ]);
    let thinMarginPercent: number = COST_SETTING_DEFAULTS.thin_margin_percent;
    if (thin === null || thin < 0 || thin > 100) {
      const raw = await this.settingsService.get('thin_margin_percent', '');
      this.logger.warn(`thin_margin_percent "${raw}" is not a percentage from 0 to 100 — using 20`);
    } else {
      thinMarginPercent = thin;
    }
    return {
      overheadPercent: overhead ?? COST_SETTING_DEFAULTS.overhead_percent,
      purgeWasteGrams: purge ?? COST_SETTING_DEFAULTS.purge_waste_grams,
      electricityRateKwh: electricity ?? COST_SETTING_DEFAULTS.electricity_rate_kwh,
      machineHourlyRate: machine ?? COST_SETTING_DEFAULTS.machine_hourly_rate,
      markupMultiplier: markup ?? COST_SETTING_DEFAULTS.markup_multiplier,
      thinMarginPercent,
      assemblyChargePerUnit: readScheduleSettings(production).assemblyChargePerUnit,
    };
  }

  async calculateJobCost(job: {
    printDuration?: number | null;
    colorChanges: number;
    purgeWasteGrams: number;
    purgeVolumeGrams?: number;
    printer?: { hourlyRate: number; wattage?: number } | null;
    materials: Array<{ gramsUsed: number; costPerGram: number }>;
  }, settings?: CostSettings): Promise<CostBreakdown> {
    const s = settings ?? (await this.loadSettings());
    const overheadPercent = s.overheadPercent;
    const purgeWastePerChange = s.purgeWasteGrams;
    const electricityRate = s.electricityRateKwh;
    // Machine hourly rate from settings (covers wear, depreciation, maintenance)
    const settingsHourlyRate = s.machineHourlyRate;

    // Material cost: sum of all job materials (costPerGram comes from material/spool)
    const materialCost = job.materials.reduce(
      (sum, m) => sum + m.gramsUsed * m.costPerGram, 0,
    );

    // Machine cost: use printer-specific rate if set, otherwise global setting
    const hours = (job.printDuration || 0) / 3600;
    const hourlyRate = (job.printer?.hourlyRate && job.printer.hourlyRate > 0)
      ? job.printer.hourlyRate
      : settingsHourlyRate;
    const machineCost = hours * hourlyRate;

    // Electricity cost: (wattage / 1000) * hours * rate per kWh
    const wattage = job.printer?.wattage || 200;
    const electricityCost = (wattage / 1000) * hours * electricityRate;

    // Waste cost (multi-color purge)
    // Priority: gcode-parsed volume > job-recorded actual waste > settings-based estimate
    const purgeGrams = (job.purgeVolumeGrams != null && job.purgeVolumeGrams > 0)
      ? job.purgeVolumeGrams
      : (job.purgeWasteGrams > 0
        ? job.purgeWasteGrams
        : job.colorChanges * purgeWastePerChange);
    const avgCostPerGram = job.materials.length > 0
      ? job.materials.reduce((sum, m) => sum + m.costPerGram, 0) / job.materials.length
      : 0;
    const wasteCost = purgeGrams * avgCostPerGram;

    // Overhead
    const overheadCost = (materialCost + machineCost + electricityCost + wasteCost) * (overheadPercent / 100);

    // Total
    const totalCost = materialCost + machineCost + electricityCost + wasteCost + overheadCost;

    return {
      materialCost: Math.round(materialCost * 1000) / 1000,
      machineCost: Math.round(machineCost * 1000) / 1000,
      electricityCost: Math.round(electricityCost * 1000) / 1000,
      wasteCost: Math.round(wasteCost * 1000) / 1000,
      overheadCost: Math.round(overheadCost * 1000) / 1000,
      totalCost: Math.round(totalCost * 1000) / 1000,
    };
  }

  async estimateFromParams(params: {
    gramsUsed: number;
    printMinutes: number;
    materialId: string;
    printerId?: string;
    colorChanges?: number;
    purgeVolumeGrams?: number;
  }): Promise<CostBreakdown & { suggestedPrice: number; markupMultiplier: number }> {
    const material = await this.prisma.material.findUnique({ where: { id: params.materialId } });
    const printer = params.printerId
      ? await this.prisma.printer.findUnique({ where: { id: params.printerId } })
      : null;

    // Markup is printer-specific; fall back to global setting
    const globalMarkup = parseFloat(await this.settingsService.get('markup_multiplier', '2.5'));
    const markupMultiplier = (printer?.markupMultiplier && printer.markupMultiplier > 0)
      ? printer.markupMultiplier
      : globalMarkup;

    // costPerGram comes from the material record — PLA, PETG, TPU each have their own cost
    const breakdown = await this.calculateJobCost({
      printDuration: params.printMinutes * 60,
      colorChanges: params.colorChanges || 0,
      purgeWasteGrams: 0,
      purgeVolumeGrams: params.purgeVolumeGrams,
      printer: printer ? { hourlyRate: printer.hourlyRate, wattage: printer.wattage } : null,
      materials: material
        ? [{ gramsUsed: params.gramsUsed, costPerGram: material.costPerGram }]
        : [],
    });

    // Suggested price = total cost × markup multiplier
    const suggestedPrice = breakdown.totalCost * markupMultiplier;

    return {
      ...breakdown,
      suggestedPrice: Math.round(suggestedPrice * 1000) / 1000,
      markupMultiplier,
    };
  }

  /**
   * Multi-color cost estimate with per-color breakdowns and
   * luminance-aware purge waste per transition.
   */
  async estimateMultiColor(input: MultiColorEstimateInput): Promise<MultiColorCostBreakdown> {
    const overheadPercent = parseFloat(await this.settingsService.get('overhead_percent', '15'));
    const globalMarkup = parseFloat(await this.settingsService.get('markup_multiplier', '2.5'));
    const basePurgeGrams = parseFloat(await this.settingsService.get('purge_waste_grams', '5'));
    const settingsHourlyRate = parseFloat(await this.settingsService.get('machine_hourly_rate', '0.400'));

    // Fetch all materials in one query
    const materialIds = [...new Set(input.colors.map(c => c.materialId))];
    const materials = await this.prisma.material.findMany({
      where: { id: { in: materialIds } },
    });
    const materialMap = new Map(materials.map(m => [m.id, m]));

    // Fetch printer
    const printer = input.printerId
      ? await this.prisma.printer.findUnique({ where: { id: input.printerId } })
      : null;

    // Per-color cost details
    const colorDetails: ColorCostDetail[] = input.colors
      .sort((a, b) => a.colorIndex - b.colorIndex)
      .map(c => {
        const mat = materialMap.get(c.materialId);
        const costPerGram = mat?.costPerGram || 0;
        return {
          colorIndex: c.colorIndex,
          materialId: c.materialId,
          materialName: mat?.name || 'Unknown',
          colorName: c.colorName || mat?.color || `Color ${c.colorIndex}`,
          gramsUsed: c.gramsUsed,
          costPerGram,
          materialCost: Math.round(c.gramsUsed * costPerGram * 1000) / 1000,
        };
      });

    const materialCost = colorDetails.reduce((sum, d) => sum + d.materialCost, 0);

    // Purge transitions — calculate per color-change pair
    const purgeTransitions: PurgeTransition[] = [];
    const sorted = [...input.colors].sort((a, b) => a.colorIndex - b.colorIndex);
    for (let i = 0; i < sorted.length - 1; i++) {
      const from = sorted[i];
      const to = sorted[i + 1];
      const purgeGrams = this.calculateTransitionPurge(
        from.colorHex, to.colorHex, basePurgeGrams,
      );
      // Purge cost uses the "to" color's material (that's what gets wasted in the nozzle)
      const toMat = materialMap.get(to.materialId);
      const purgeCost = purgeGrams * (toMat?.costPerGram || 0);
      purgeTransitions.push({
        fromColorIndex: from.colorIndex,
        toColorIndex: to.colorIndex,
        purgeGrams: Math.round(purgeGrams * 100) / 100,
        purgeCost: Math.round(purgeCost * 1000) / 1000,
      });
    }

    const totalPurgeGrams = purgeTransitions.reduce((sum, t) => sum + t.purgeGrams, 0);
    const wasteCost = purgeTransitions.reduce((sum, t) => sum + t.purgeCost, 0);

    // Machine cost — printer-specific rate, fallback to global setting
    const hours = (input.printMinutes || 0) / 60;
    const hourlyRate = (printer?.hourlyRate && printer.hourlyRate > 0)
      ? printer.hourlyRate
      : settingsHourlyRate;
    const machineCost = hours * hourlyRate;

    // Electricity cost
    const electricityRate = parseFloat(await this.settingsService.get('electricity_rate_kwh', '0.025'));
    const wattage = printer?.wattage || 200;
    const electricityCost = (wattage / 1000) * hours * electricityRate;

    // Markup — printer-specific, fallback to global
    const markupMultiplier = (printer?.markupMultiplier && printer.markupMultiplier > 0)
      ? printer.markupMultiplier
      : globalMarkup;

    // Overhead
    const overheadCost = (materialCost + machineCost + electricityCost + wasteCost) * (overheadPercent / 100);
    const totalCost = materialCost + machineCost + electricityCost + wasteCost + overheadCost;
    const suggestedPrice = totalCost * markupMultiplier;

    return {
      materialCost: Math.round(materialCost * 1000) / 1000,
      machineCost: Math.round(machineCost * 1000) / 1000,
      electricityCost: Math.round(electricityCost * 1000) / 1000,
      wasteCost: Math.round(wasteCost * 1000) / 1000,
      overheadCost: Math.round(overheadCost * 1000) / 1000,
      totalCost: Math.round(totalCost * 1000) / 1000,
      colorDetails,
      purgeTransitions,
      totalPurgeGrams: Math.round(totalPurgeGrams * 100) / 100,
      suggestedPrice: Math.round(suggestedPrice * 1000) / 1000,
      markupMultiplier,
    };
  }

  /**
   * Estimate cost for one or more 3MF plates in a single call.
   * Each plate is costed independently; multicolor plates resolve material
   * by materialType from the DB, falling back to defaultMaterialId.
   */
  async estimatePlates(dto: EstimatePlatesDto): Promise<EstimatePlatesResult> {
    // Fetch default material
    const defaultMaterial = await this.prisma.material.findUnique({
      where: { id: dto.defaultMaterialId },
    });

    // Collect all material types referenced by tools across all plates
    const materialTypes = new Set<string>();
    for (const plate of dto.plates) {
      for (const tool of plate.tools) {
        if (tool.materialType) materialTypes.add(tool.materialType.toUpperCase());
      }
    }

    // Fetch cheapest material per type (one query, first-match wins after sort)
    const typeToMaterial = new Map<string, { costPerGram: number }>();
    if (materialTypes.size > 0) {
      const byType = await this.prisma.material.findMany({
        where: { type: { in: [...materialTypes] as any } },
        orderBy: { costPerGram: 'asc' },
        select: { type: true, costPerGram: true },
      });
      for (const mat of byType) {
        if (!typeToMaterial.has(mat.type)) {
          typeToMaterial.set(mat.type, { costPerGram: mat.costPerGram });
        }
      }
    }

    // Fetch printer once
    const printer = dto.printerId
      ? await this.prisma.printer.findUnique({ where: { id: dto.printerId } })
      : null;

    // Settings are read once for every plate (spec §0.2).
    const settings = await this.loadSettings();
    const globalMarkup = settings.markupMultiplier;
    const markupMultiplier =
      printer?.markupMultiplier && printer.markupMultiplier > 0
        ? printer.markupMultiplier
        : globalMarkup;

    const plates: PlateCostResult[] = await Promise.all(
      dto.plates.map(async (plate) => {
        const isMultiColor = plate.tools.length > 1;

        // Resolve materials for this plate.
        // Both single-tool and multi-tool plates attempt materialType resolution
        // first; defaultMaterial is the fallback for unknown/missing types.
        let materials: Array<{ gramsUsed: number; costPerGram: number }>;
        if (plate.tools.length > 0) {
          materials = plate.tools.map((tool) => {
            const typeMat = tool.materialType
              ? typeToMaterial.get(tool.materialType.toUpperCase())
              : undefined;
            const costPerGram =
              typeMat?.costPerGram ?? defaultMaterial?.costPerGram ?? 0;
            return { gramsUsed: tool.filamentGrams, costPerGram };
          });
        } else {
          // No tool metadata — use total weight against default material
          materials = defaultMaterial
            ? [{ gramsUsed: plate.weightGrams, costPerGram: defaultMaterial.costPerGram }]
            : [{ gramsUsed: plate.weightGrams, costPerGram: 0 }];
        }

        // Estimate purge waste grams using luminance-aware logic if multicolor.
        // Since we don't know the exact sequence of tool changes in a 3MF plate info,
        // we use the average transition purge between all distinct pairs of tools.
        let purgeWasteGrams = 0;
        if (plate.toolChanges > 0 && isMultiColor) {
          const basePurge = settings.purgeWasteGrams;
          let totalPurgeRate = 0;
          let pairCount = 0;
          for (let i = 0; i < plate.tools.length; i++) {
            for (let j = 0; j < plate.tools.length; j++) {
              if (i === j) continue;
              totalPurgeRate += this.calculateTransitionPurge(
                plate.tools[i].colorHex,
                plate.tools[j].colorHex,
                basePurge,
              );
              pairCount++;
            }
          }
          const avgPurge = pairCount > 0 ? totalPurgeRate / pairCount : basePurge;
          purgeWasteGrams = plate.toolChanges * avgPurge;
        }

        const breakdown = await this.calculateJobCost({
          printDuration: plate.printSeconds,
          colorChanges: plate.toolChanges,
          purgeWasteGrams,
          printer: printer
            ? { hourlyRate: printer.hourlyRate, wattage: printer.wattage }
            : null,
          materials,
        }, settings);

        const suggestedPrice = breakdown.totalCost * markupMultiplier;

        return {
          plateIndex: plate.plateIndex,
          name: plate.name,
          printSeconds: plate.printSeconds,
          weightGrams: plate.weightGrams,
          isMultiColor,
          breakdown: {
            ...breakdown,
            suggestedPrice: Math.round(suggestedPrice * 1000) / 1000,
            markupMultiplier,
          },
        };
      }),
    );

    const grandTotalCost = plates.reduce((sum, p) => sum + p.breakdown.totalCost, 0);
    const grandSuggestedPrice = plates.reduce(
      (sum, p) => sum + p.breakdown.suggestedPrice,
      0,
    );

    return {
      plates,
      grandTotalCost: Math.round(grandTotalCost * 1000) / 1000,
      grandSuggestedPrice: Math.round(grandSuggestedPrice * 1000) / 1000,
      markupMultiplier,
    };
  }
}
